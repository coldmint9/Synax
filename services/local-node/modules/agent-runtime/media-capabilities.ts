import type { MessagePart, ToolResultOutput } from "../../infrastructure/llm-runtime/contracts.js";
import type {
  ResolvedModelSelection,
  LlmGatewayMessage,
} from "../../infrastructure/llm-runtime/types.js";
import {
  MAX_FILE_BYTES,
  MAX_INPUT_BYTES,
  inputParts,
  modalityForMime,
  type InputCapabilities,
  type InputModality,
  type RuntimeAsset,
} from "./content-parts.js";
import { getAsset, readAsset, validateAssets, prepareAssets, modelContentParts } from "./media-assets.js";
import { AgentRuntimeError } from "./runtime-errors.js";
import type { StreamTurnRequest } from "./contracts.js";
import { resolveMediaProfile } from "../../infrastructure/llm-runtime/media-profile.js";
import { parseAssetInput } from "./file-input/index.js";
import { isNativeVisual } from "./file-input/registry.js";
import { isHeicImage, decodeHeicToJpeg } from "./image-input/heic-image.js";
import { encodeForWire } from "./wire-image.js";
import { MAX_VIDEO_BYTES } from "./video-input/contracts.js";
import { VideoDecodeError, videoContactSheet } from "./video-input/index.js";
import { videoSupportsNative } from "./video-input/native-input.js";
import { supportsOfficeMediaType } from "./file-input/office-rust.js";




export const UNDECLARED_MODALITIES_REASON =
  "输入模态未确认，请在设置声明或选择兼容模型 / Input modalities unconfirmed";
const caps = (
  modalities?: InputModality[],
  mediaTypes?: string[],
  maxFileBytes = MAX_FILE_BYTES,
  maxTotalBytes = MAX_INPUT_BYTES,
  maxFiles = 10,
): InputCapabilities => ({
  modalities: modalities ?? ["text"],
  verified: !!modalities,
  status: modalities ? "verified" : "undeclared",
  ...(modalities ? {} : { reason: UNDECLARED_MODALITIES_REASON }),
  mediaTypes,
  maxFileBytes,
  maxTotalBytes,
  maxFiles,
});






export function acceptsInputMedia(
  capability: InputCapabilities | undefined,
  modality: "image" | "video",
  mediaType: string,
): boolean {
  if (!capability?.verified || !capability.modalities.includes(modality))
    return false;
  if (!capability.mediaTypes?.length) return true;
  return capability.mediaTypes.some((pattern) =>
    pattern.endsWith("/*")
      ? mediaType.startsWith(pattern.slice(0, -1))
      : pattern === mediaType,
  );
}


function decodedToFrames(
  asset: RuntimeAsset,
  capability: InputCapabilities,
): boolean {
  return (
    asset.mediaType.startsWith("video/") &&
    !videoSupportsNative(capability, asset.mediaType)
  );
}







function transcodedToJpeg(
  asset: RuntimeAsset,
  capability: InputCapabilities,
): boolean {
  return (
    isHeicImage(asset.mediaType) &&
    !acceptsInputMedia(capability, "image", asset.mediaType) &&
    acceptsInputMedia(capability, "image", "image/jpeg")
  );
}

export function nativeInputCapabilities(
  selection: ResolvedModelSelection,
): InputCapabilities {
  const declared = selection.modelDef.inputModalities;
  const profile = resolveMediaProfile({
    npm: selection.provider.npm,
    apiFormat: selection.apiFormat,
    providerId: selection.providerId,
    modelId: selection.modelId,
    baseUrl: selection.config.baseUrl ?? selection.provider.api,
  });
  
  const usable = declared?.length
    ? [
        ...new Set<InputModality>([
          "text",
          ...declared.filter(
            (modality) =>
              (modality === "text" || modality === "image" || modality === "video") &&
              (modality === "text" || !profile.carriers || profile.carriers.includes(modality)),
          ),
        ]),
      ]
    : undefined;
  return {
    modalities: usable ?? ["text"],
    verified: Boolean(usable),
    status: usable
      ? profile.carriers
        ? "verified"
        : "declared"
      : "undeclared",
    ...(usable ? {} : { reason: UNDECLARED_MODALITIES_REASON }),
    ...(profile.mediaTypes ? { mediaTypes: profile.mediaTypes.filter(isNativeVisual) } : {}),
    maxFileBytes: profile.limits.maxFileBytes ?? MAX_FILE_BYTES,
    maxTotalBytes: profile.limits.maxTotalBytes ?? MAX_INPUT_BYTES,
    maxFiles: profile.limits.maxFiles ?? 10,
  };
}

export function assertMediaCapabilities(
  assets: RuntimeAsset[],
  capability: InputCapabilities,
): void {
  if (!assets.length) return;
  if (!capability.verified)
    throw new AgentRuntimeError(
      "Input modalities are unconfirmed. Declare the model capabilities or select a verified model.",
      "MEDIA_CAPABILITY_UNKNOWN",
      422,
    );
  
  const travelling = assets.filter((a) => !decodedToFrames(a, capability));
  if (
    assets.length > capability.maxFiles ||
    travelling.some((a) => a.size > capability.maxFileBytes) ||
    travelling.reduce((s, a) => s + a.size, 0) > capability.maxTotalBytes
  )
    throw new AgentRuntimeError(
      "Attachments exceed the selected backend file/request limits.",
      "MEDIA_TOO_LARGE",
      413,
    );
  
  const oversizedVideo = assets.find(
    (a) => a.mediaType.startsWith("video/") && a.size > MAX_VIDEO_BYTES,
  );
  if (oversizedVideo)
    throw new AgentRuntimeError(
      `${oversizedVideo.filename} is ${(oversizedVideo.size / (1024 * 1024)).toFixed(1)} MiB; video attachments are limited to ${MAX_VIDEO_BYTES / (1024 * 1024)} MiB.`,
      "MEDIA_TOO_LARGE",
      413,
    );
  for (const a of assets) {
    if (decodedToFrames(a, capability)) {
      if (!acceptsInputMedia(capability, "image", "image/jpeg"))
        throw new AgentRuntimeError(
          `${a.filename} is a video, and the selected model accepts neither video nor images, so no frame sheet can reach it. Select a model that reads video or images.`,
          "UNSUPPORTED_MEDIA",
          422,
        );
      continue;
    }
    if (transcodedToJpeg(a, capability)) continue;
    const matches = (pattern: string) =>
      pattern.endsWith("/*")
        ? a.mediaType.startsWith(pattern.slice(0, -1))
        : a.mediaType === pattern;
    if (
      !capability.modalities.includes(modalityForMime(a.mediaType)) ||
      (capability.mediaTypes && !capability.mediaTypes.some(matches))
    )
      throw new AgentRuntimeError(
        `The selected model/protocol cannot receive ${a.filename} (${a.mediaType}). Select a compatible model or remove it.`,
        "UNSUPPORTED_MEDIA",
        422,
      );
  }
}
export async function sessionInputCapabilities(
  sessionId: string,
  model?: string,
): Promise<InputCapabilities> {
  const { agentRuntimeStore: store } = await import("./session-store.js");
  const { resolveSessionBackend, resolveBackendModel } =
    await import("./backends/backend-binding.js");
  const session = store.getSession(sessionId),
    binding = resolveSessionBackend(sessionId);
  if (binding.id === "native") {
    const { resolveGatewaySelection } =
      await import("../../infrastructure/llm-runtime/gateway.js");
    return nativeInputCapabilities(
      await resolveGatewaySelection({
        projectId: session.projectId,
        purpose: "agent",
        model: resolveBackendModel(sessionId, { model }) ?? undefined,
      }),
    );
  }
  return caps(["text"], ["text/plain"]);
}
export async function validateInputMedia(
  sessionId: string,
  input: StreamTurnRequest,
): Promise<void> {
  const { agentRuntimeStore: store } = await import("./session-store.js");
  const session = store.getSession(sessionId);
  await prepareAssets(inputParts(input), session.projectId);
  validateAssets(inputParts(input), session.projectId);
}
function assetId(data: unknown): string | undefined {
  const text =
    data instanceof URL ? data.href : typeof data === "string" ? data : "";
  return text.startsWith("synax-asset:") ? text.slice(12) : undefined;
}
function referencedAssets(
  messages: LlmGatewayMessage[],
  projectId?: string,
): RuntimeAsset[] {
  const found: RuntimeAsset[] = [];
  for (const message of messages)
    if (Array.isArray(message.content))
      for (const p of message.content) {
        if (p.type === "file") {
          const id = assetId(p.data);
          if (id) found.push(getAsset(id, projectId));
        }
      }
  return found;
}






export function officeAssetReference(asset: RuntimeAsset): string {
  const size =
    asset.size >= 1024
      ? `${(asset.size / 1024).toFixed(1)} KiB`
      : `${asset.size} B`;
  return `附件：${asset.filename}（${asset.mediaType}，${size}）。这是 Office 文档，正文与内嵌图片尚未加载；需要阅读时调用 office.extract，参数 {"assetId":"${asset.id}"}。`;
}


function jpegCopyName(filename: string): string {
  return `${filename.replace(/\.(heic|heif)$/i, "")}.jpg`;
}

export async function resolveMediaMessages(
  messages: LlmGatewayMessage[],
  selection: ResolvedModelSelection,
  projectId?: string,
): Promise<LlmGatewayMessage[]> {
  if (!projectId && referencedAssets(messages).length)
    throw new AgentRuntimeError("Media requires a project context.", "MEDIA_PROJECT_REQUIRED", 400);
  
  const capability = nativeInputCapabilities(selection);
  const existingVisuals = [...new Map(referencedAssets(messages, projectId).filter(a => isNativeVisual(a.mediaType)).map(a => [a.id, a])).values()];
  
  const travellingVisuals = existingVisuals.filter((a) => !decodedToFrames(a, capability));
  let remainingFiles = Math.max(0, capability.maxFiles - travellingVisuals.length);
  let remainingBytes = Math.max(0, capability.maxTotalBytes - travellingVisuals.reduce((sum, a) => sum + a.size, 0));
  const parsedAssets = new Map<string, ReturnType<typeof modelContentParts>>();
  let hasRenderedPages = false;
  const resolvedMessages: LlmGatewayMessage[] = [];
  const frameSheets = new Map<string, ReturnType<typeof modelContentParts>>();
  const jpegCopies = new Map<string, ReturnType<typeof modelContentParts>>();
  







  const videoFramesFor = async (
    asset: RuntimeAsset,
  ): Promise<ReturnType<typeof modelContentParts>> => {
    const cached = frameSheets.get(asset.id);
    if (cached) return cached;
    let parts: ReturnType<typeof modelContentParts>;
    try {
      const sheet = await videoContactSheet(asset);
      parts = [{ type: "text", text: sheet.text }];
      for (const page of sheet.pages) {
        if (remainingFiles <= 0 || page.bytes.length > remainingBytes) {
          parts.push({
            type: "text",
            text: `视频 ${asset.filename} 的帧序列未能附加：本次请求的图片数量或体积预算已用尽。移除其它附件后可再读一次。`,
          });
          continue;
        }
        remainingFiles -= 1;
        remainingBytes -= page.bytes.length;
        hasRenderedPages = true;
        parts.push(
          { type: "text", text: page.context },
          {
            type: "file",
            data: page.bytes,
            mediaType: page.mediaType,
            filename: `${asset.filename}.frames.jpg`,
            providerOptions: { openai: { imageDetail: "high" } },
          },
        );
      }
    } catch (error) {
      const detail =
        error instanceof VideoDecodeError
          ? `${error.message} (${error.code})`
          : (error as Error).message;
      parts = [
        {
          type: "text",
          text: `视频：${asset.filename}（${asset.mediaType}）。当前模型不能直接接收视频，需要先抽帧成图片，但本地抽帧失败：${detail}。不要描述或推断该视频的画面；用户需要该内容时，说明这个文件暂时无法读取。`,
        },
      ];
    }
    frameSheets.set(asset.id, parts);
    return parts;
  };
  







  const jpegCopyFor = async (
    asset: RuntimeAsset,
  ): Promise<ReturnType<typeof modelContentParts>> => {
    const cached = jpegCopies.get(asset.id);
    if (cached) return cached;
    let parts: ReturnType<typeof modelContentParts>;
    try {
      const bytes = await readAsset(asset.id, projectId);
      const wire = await encodeForWire(asset.id, bytes, asset.mediaType);
      if (wire.mediaType !== "image/jpeg")
        throw new Error(
          (await decodeHeicToJpeg(bytes, asset.id)).reason ??
            "no HEIC decoder is available",
        );
      if (remainingFiles <= 0 || wire.bytes.length > remainingBytes) {
        parts = [
          {
            type: "text",
            text: `图片 ${asset.filename} 的 JPEG 副本未能附加：本次请求的图片数量或体积预算已用尽。移除其它附件后可再读一次。`,
          },
        ];
      } else {
        remainingFiles -= 1;
        remainingBytes -= wire.bytes.length;
        hasRenderedPages = true;
        parts = [
          {
            type: "file",
            data: Buffer.from(wire.bytes),
            mediaType: "image/jpeg",
            filename: jpegCopyName(asset.filename),
            providerOptions: { openai: { imageDetail: "high" } },
          },
        ];
      }
    } catch (error) {
      parts = [
        {
          type: "text",
          text: `图片：${asset.filename}（${asset.mediaType}）。当前模型不能直接接收 HEIC，本地转换成 JPEG 失败：${(error as Error).message}。不要描述或推断该图片的画面；用户需要该内容时，说明需要另存为 JPEG 后重新上传。`,
        },
      ];
    }
    jpegCopies.set(asset.id, parts);
    return parts;
  };
  for (const message of messages) {
    if (!Array.isArray(message.content)) {
      resolvedMessages.push(message);
      continue;
    }
    const content: ReturnType<typeof modelContentParts> = [];
    for (const part of message.content) {
      if (part.type !== "file") { content.push(part); continue; }
      const id = assetId(part.data);
      if (!id) {
        if (isNativeVisual(part.mediaType)) { content.push(part); continue; }
        throw new AgentRuntimeError("Document input requires a local asset reference; use a file parsing tool first.", "UNSUPPORTED_FILE", 422);
      }
      const asset = getAsset(id, projectId);
      if (isNativeVisual(asset.mediaType)) {
        if (decodedToFrames(asset, capability))
          content.push(...(await videoFramesFor(asset)));
        else if (transcodedToJpeg(asset, capability))
          content.push(...(await jpegCopyFor(asset)));
        else content.push(part);
        continue;
      }
      let parsed = parsedAssets.get(id);
      if (!parsed && supportsOfficeMediaType(asset.mediaType)) {
        
        parsed = [{ type: "text", text: officeAssetReference(asset) }];
        parsedAssets.set(id, parsed);
      }
      if (!parsed) {
        try {
          const supportsImages = capability.verified &&
            capability.modalities.includes("image") &&
            (!capability.mediaTypes?.length || capability.mediaTypes.some(
              type => type === "image/png" || type === "image/*",
            ));
          const document = await parseAssetInput(asset, supportsImages ? {
            maxPages: remainingFiles,
            maxImageBytes: capability.maxFileBytes,
            maxTotalBytes: remainingBytes,
          } : undefined);
          const images = document.images ?? [];
          assertMediaCapabilities(images.map(image => ({
            ...asset,
            filename: `${asset.filename}.page-${image.page}.png`,
            mediaType: image.mediaType,
            size: image.bytes.length,
          })), { ...capability, maxFiles: remainingFiles, maxTotalBytes: remainingBytes });
          
          parsed = [{ type: "text", text: document.text }];
          for (const image of images) {
            parsed.push({
              type: "text",
              text: image.context ?? `文件：${asset.filename}，第 ${image.page} 页完整页面图像。请结合该页文字和前后文分析图片、流程图及其关系。`,
            }, {
              type: "file",
              data: Buffer.from(image.bytes),
              mediaType: image.mediaType,
              filename: `${asset.filename}.page-${image.page}.png`,
              providerOptions: { openai: { imageDetail: "high" } },
            });
          }
          
          hasRenderedPages ||= images.length > 0;
          remainingFiles -= images.length;
          remainingBytes -= images.reduce((sum, image) => sum + image.bytes.length, 0);
        } catch (error) {
          if (!(error instanceof AgentRuntimeError) ||
            !(message.role === "assistant" || message.providerOptions?.synax?.toolCallId || message.providerOptions?.synax?.generatedMedia)) throw error;
          parsed = [{ type: "text", text: `Binary asset retained for download or a parsing tool: ${JSON.stringify(asset)}. ${error.message}` }];
        }
        parsedAssets.set(id, parsed);
      }
      content.push(...parsed);
    }
    resolvedMessages.push({ ...message, content } as LlmGatewayMessage);
  }
  messages = resolvedMessages;
  
  if (selection.provider.npm !== "@ai-sdk/google")
    messages = messages.flatMap((message) => {
      if (message.role !== "assistant" || !Array.isArray(message.content))
        return [message];
      const files = message.content.filter((part) => part.type === "file");
      if (!files.length) return [message];
      const text = message.content.filter((part) => part.type !== "file");
      return [
        ...(text.length ? [{ ...message, content: text }] : []),
        {
          role: "user" as const,
          content: [
            {
              type: "text" as const,
              text: "Previously generated assistant media, retained as context; this is not a new user request.",
            },
            ...files,
          ],
          providerOptions: { synax: { generatedMedia: true } },
        },
      ];
    });
  






  const wireToolMedia = async (part: MessagePart): Promise<MessagePart> => {
    if (part.type !== "file") return part;
    const id = assetId(part.data);
    if (!id) return part;
    const asset = getAsset(id, projectId);
    try {
      assertMediaCapabilities([asset], capability);
      if (!transcodedToJpeg(asset, capability)) return part;
      
      const wire = await encodeForWire(
        asset.id,
        await readAsset(asset.id, projectId),
        asset.mediaType,
      );
      if (wire.mediaType !== "image/jpeg")
        return {
          type: "text",
          text: `图片：${asset.filename}（${asset.mediaType}）。当前模型不能直接接收 HEIC，本地转换成 JPEG 失败。不要描述或推断该图片的画面。`,
        };
      return {
        ...part,
        data: Buffer.from(wire.bytes),
        mediaType: "image/jpeg",
        filename: jpegCopyName(asset.filename),
      };
    } catch (error) {
      if (!(error instanceof AgentRuntimeError)) throw error;
      return {
        type: "text",
        text: `Media asset retained: ${JSON.stringify(asset)}. This model cannot receive these bytes (${error.message}). Use a compatible media tool or model to inspect it.`,
      };
    }
  };
  messages = await Promise.all(
    messages.map(async (message) => {
      if (
        message.role !== "user" ||
        !(
          message.providerOptions?.synax?.toolCallId ||
          message.providerOptions?.synax?.generatedMedia
        ) ||
        !Array.isArray(message.content)
      )
        return message;
      return {
        ...message,
        content: await Promise.all(message.content.map(wireToolMedia)),
      };
    }),
  );
  const assets = referencedAssets(messages, projectId);
  if (!assets.length && !hasRenderedPages) return messages;
  if (assets.length && !projectId)
    throw new AgentRuntimeError(
      "Media requires a project context.",
      "MEDIA_PROJECT_REQUIRED",
      400,
    );
  assertMediaCapabilities(
    [...new Map(assets.map((a) => [a.id, a])).values()],
    nativeInputCapabilities(selection),
  );
  const cache = new Map<string, Buffer>();
  for (const asset of assets)
    if (!cache.has(asset.id))
      cache.set(asset.id, await readAsset(asset.id, projectId));
  const hydrated = messages.map((message) =>
    typeof message.content === "string"
      ? message
      : ({
          ...message,
          content: message.content.map((p) => {
            if (p.type === "file") {
              const id = assetId(p.data);
              if (id) return { ...p, data: cache.get(id)! };
            }
            return p;
          }),
        } as LlmGatewayMessage),
  );
  if (
    selection.apiFormat === "openai" &&
    selection.provider.npm !== "@ai-sdk/google"
  )
    return hydrated;
  const compiled: LlmGatewayMessage[] = [];
  for (const message of hydrated) {
    const callId =
      message.role === "user"
        ? message.providerOptions?.synax?.toolCallId
        : undefined;
    const previous = compiled.at(-1);
    if (
      typeof callId !== "string" ||
      message.role !== "user" ||
      !Array.isArray(message.content) ||
      previous?.role !== "tool" ||
      !message.content.every(
        (p) =>
          p.type === "text" ||
          (p.type === "file" && p.data instanceof Uint8Array),
      )
    ) {
      compiled.push(message);
      continue;
    }
    const target = previous.content.find(
      (p) => p.type === "tool-result" && p.toolCallId === callId,
    );
    if (
      !target ||
      target.type !== "tool-result" ||
      !["text", "json", "content"].includes(target.output.type)
    ) {
      compiled.push(message);
      continue;
    }
    const value: Extract<ToolResultOutput, { type: "content" }>["value"] = [];
    for (const part of message.content) {
      if (part.type === "text") value.push({ type: "text", text: part.text });
      else if (part.type === "file")
        value.push({
          type: "file",
          mediaType: part.mediaType,
          filename: part.filename,
          ...(part.providerOptions
            ? { providerOptions: part.providerOptions }
            : {}),
          data: {
            type: "data",
            data: Buffer.from(part.data as Uint8Array).toString("base64"),
          },
        });
    }
    const existing = "value" in target.output ? target.output.value : "";
    compiled[compiled.length - 1] = {
      ...previous,
      content: previous.content.map((p) =>
        p === target
          ? {
              ...p,
              output: {
                type: "content" as const,
                value: [
                  {
                    type: "text" as const,
                    text:
                      typeof existing === "string"
                        ? existing
                        : JSON.stringify(existing),
                  },
                  ...value,
                ],
              },
            }
          : p,
      ),
    };
  }
  return compiled;
}
export async function draftInputCapabilities(
  projectId: string,
  backendId: string,
  model?: string,
): Promise<InputCapabilities> {
  if (backendId !== "native")
    throw new AgentRuntimeError(
      "External CLI and ACP engines have been removed. Start a native Synax session.",
      "BACKEND_REMOVED",
      410,
    );
  const { resolveGatewaySelection } =
    await import("../../infrastructure/llm-runtime/gateway.js");
  return nativeInputCapabilities(
    await resolveGatewaySelection({ projectId, purpose: "agent", model }),
  );
}
