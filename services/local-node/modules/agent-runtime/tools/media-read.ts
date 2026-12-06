import fsp from "node:fs/promises";
import path from "node:path";
import { z } from "zod/v4";
import type { RegisteredTool } from "../contracts.js";
import { bindAssets, createAsset, getAsset, readAssetRange, sessionHasAsset } from "../media-assets.js";
import {
  MAX_FILE_BYTES,
  modalityForMime,
  type InputCapabilities,
  type RuntimeContentPart,
} from "../content-parts.js";
import { AgentRuntimeError } from "../runtime-errors.js";
import { agentRuntimeStore } from "../session-store.js";
import { resolveWorkspacePath } from "./workspace.js";
import { parseAssetInput, resolveFileParts } from "../file-input/index.js";
import { acceptsInputMedia, sessionInputCapabilities } from "../media-capabilities.js";
import {
  MAX_EXTRACTED_CHARACTERS,
  MAX_PARSED_CHARACTERS,
  isNativeVisual,
  isVisualDocument,
} from "../file-input/registry.js";
import { requestedLimit } from "../validation/requested-limit.js";
import { fetchRemoteImage } from "../file-input/remote-image.js";
import { VideoDecodeError, videoContactSheet } from "../video-input/index.js";
import { videoSupportsNative } from "../video-input/native-input.js";
const MAX_BINARY_PAGE_BYTES = 4096;

const mediaReadSchema = z
  .object({
    assetId: z.string().optional().describe("Asset ID attached to this session. Omit when using path."),
    path: z.string().optional().describe("File relative to cwd, or an absolute path in any workspace directory. Omit when using assetId. Use this to attach a file before passing its returned asset ID to generation tools."),
    assetOnly: z.boolean().optional().describe("Explicit tool-extension import: retain the original file as an opaque session asset for a parsing, OCR or transcription tool. Return metadata only; never expose binary bytes to the model. Default false reads the asset."),
    offset: z.number().int().min(0).optional().describe("Zero-based character offset into the parsed document text. Continue with the nextOffset returned by the previous page. Documents only; images, audio and video are read whole."),
    limit: z.number().int().optional().describe("Characters to return for one page. Default and maximum 100000; larger requests are clamped."),
    byteOffset: z.number().int().min(0).optional().describe("Read raw bytes starting at this zero-based offset. Use nextByteOffset to continue."),
    byteLimit: z.number().int().min(1).max(MAX_BINARY_PAGE_BYTES).optional().describe("Read a raw Base64 page of at most this many bytes. Defaults to 4096."),
    frames: z.boolean().optional().describe("Return a labelled contact sheet of decoded frames instead of native video input. Use it when the selected model cannot read video, or when the model needs explicit timecodes."),
  })
  .refine(
    (a) => Boolean(a.assetId) !== Boolean(a.path),
    "Provide exactly one assetId or path.",
  )
  .refine(
    (a) =>
      !a.assetOnly ||
      (a.offset === undefined && a.limit === undefined && a.frames === undefined &&
        a.byteOffset === undefined && a.byteLimit === undefined),
    "assetOnly imports cannot be paged or decoded.",
  )
  .refine(
    (a) => (a.byteOffset === undefined && a.byteLimit === undefined) ||
      (a.offset === undefined && a.limit === undefined && a.frames === undefined),
    "Raw byte paging cannot be combined with document paging or video decoding.",
  );

export const mediaReadTool: RegisteredTool = {
  id: "media.read",
  label: "Read media",
  description:
    `Read an attached asset by assetId or a workspace file by path. Provide exactly one assetId or path. Files must be at most ${MAX_FILE_BYTES / (1024 * 1024)} MiB. PDF, Markdown, DOCX, XLSX and PPTX provide text and visual context to models with confirmed image input. Long documents return a text preview plus a paging hint; pass offset and limit to read further pages of the parsed text. Markdown local images are resolved relative to the document; public HTTP(S) images are downloaded with bounded, SSRF-safe validation. Office embedded images are extracted locally; complete Office layout, charts and vector diagrams require LibreOffice (optionally configured via SYNAX_LIBREOFFICE_PATH). Text-only models receive text and explicit warnings about unread visual content. Images use native media input. Videos are decoded by the bundled ffmpeg runtime into a labelled, timecoded contact sheet and read as an image unless the model verifies native video input; pass frames=true to force the sheet. For audio use media.transcribe when a transcription model is configured. Opaque attachments return a bounded Base64 byte page; use byteOffset and byteLimit to continue or assetOnly for metadata.`,
  category: "read",
  mutability: "read",
  resumeBehavior: "auto",
  internalGate: "none",
  inputSchema: mediaReadSchema,
  getPattern(args) {
    return (args as { path?: string })?.path;
  },
  async execute(input) {
    const args = mediaReadSchema.parse(input.args);
    const session = agentRuntimeStore.getSession(input.sessionId);
    let asset;
    let imageLoader: Parameters<typeof resolveFileParts>[3];
    if (args.assetId) {
      if (!sessionHasAsset(input.sessionId, args.assetId))
        throw new Error("Asset is not attached to this session.");
      asset = getAsset(args.assetId, session.projectId);
    } else {
      const file = resolveWorkspacePath(args.path!, input.sessionId);
      const stat = await fsp.stat(file);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES)
        throw new Error(
          `Media must be a file of at most ${MAX_FILE_BYTES / (1024 * 1024)} MiB.`,
        );
      asset = await createAsset(
        session.projectId,
        path.basename(file),
        await fsp.readFile(file),
      );
      imageLoader = async (source) => {
        if (/^https?:\/\//i.test(source))
          return (await fetchRemoteImage(source, 10 * 1024 * 1024)).bytes;
        const imagePath = path.resolve(path.dirname(file), source);
        const safeImagePath = resolveWorkspacePath(imagePath, input.sessionId);
        const bytes = await fsp.readFile(safeImagePath);
        if (bytes.byteLength > 10 * 1024 * 1024)
          throw new Error("Markdown 图片超过 10 MiB。");
        return bytes;
      };
    }
    const parts = [{ type: modalityForMime(asset.mediaType), assetId: asset.id }];
    const readBytes = async () => {
      const byteOffset = Math.min(args.byteOffset ?? 0, asset.size);
      const length = Math.min(args.byteLimit ?? MAX_BINARY_PAGE_BYTES, asset.size - byteOffset);
      const bytes = await readAssetRange(asset.id, asset.projectId, byteOffset, length);
      const nextByteOffset = byteOffset + bytes.length;
      await bindAssets(input.sessionId, parts, session.projectId);
      return {
        result: {
          asset,
          byteOffset,
          nextByteOffset: bytes.length && nextByteOffset < asset.size ? nextByteOffset : null,
          encoding: "base64",
          data: bytes.toString("base64"),
        },
        displaySummary: `Read ${bytes.length} bytes from ${asset.filename} at byte ${byteOffset}`,
        artifacts: [],
      };
    };
    if (args.assetOnly) {
      await bindAssets(input.sessionId, parts, session.projectId);
      return {
        result: { asset },
        contentParts: [],
        displaySummary: `Attached ${asset.filename} (${asset.mediaType}, ${asset.size} bytes)`,
        artifacts: [],
      };
    }
    if (asset.size === 0 || args.byteOffset !== undefined || args.byteLimit !== undefined)
      return readBytes();
    if (args.assetId && asset.mediaType.startsWith("audio/")) {
      return {
        result: { asset, readingTool: "media.transcribe", audio: asset.id },
        displaySummary: `Audio attachment ${asset.filename}`,
        artifacts: [],
      };
    }
    if (args.offset !== undefined || args.limit !== undefined) {
      if (isNativeVisual(asset.mediaType))
        throw new Error("offset/limit 只适用于文档，图片、音频和视频请直接读取。");
      
      const parsed = await parseAssetInput(
        asset,
        undefined,
        undefined,
        MAX_EXTRACTED_CHARACTERS,
      );
      const totalCharacters = parsed.text.length;
      const offset = Math.min(
        Math.max(0, Math.trunc(args.offset ?? 0)),
        totalCharacters,
      );
      const limit = requestedLimit(
        args.limit,
        MAX_PARSED_CHARACTERS,
        MAX_PARSED_CHARACTERS,
      );
      const page = parsed.text.slice(
        offset,
        Math.min(totalCharacters, offset + Math.max(0, limit - 200)),
      );
      const label =
        asset.filename.length > 80
          ? `${asset.filename.slice(0, 77)}…`
          : asset.filename;
      const header = page.length
        ? `文件：${label}（第 ${offset + 1}-${
            offset + page.length
          } 字符，共 ${totalCharacters} 字符）\n`
        : `文件：${label}（共 ${totalCharacters} 字符）\n`;
      const text = page.length
        ? header + page
        : `${header}${
            offset >= totalCharacters
              ? "（已到文档末尾）"
              : "（limit 太小，无法容纳内容；请增大 limit）"
          }`;
      await bindAssets(input.sessionId, parts, session.projectId);
      return {
        result: {
          asset,
          offset,
          totalCharacters,
          nextOffset:
            offset + page.length < totalCharacters
              ? offset + page.length
              : null,
        },
        contentParts: [{ type: "text", text }],
        displaySummary: page.length
          ? `Read ${asset.filename} characters ${offset + 1}-${
              offset + page.length
            } of ${totalCharacters}`
          : `Read ${asset.filename}: ${
              offset >= totalCharacters ? "end of document" : "no page content"
            } (${totalCharacters} characters)`,
        artifacts: [],
      };
    }
    const video = asset.mediaType.startsWith("video/");
    const capability =
      isVisualDocument(asset.mediaType) || video
        ? await sessionInputCapabilities(
            input.sessionId,
            input.runId
              ? (agentRuntimeStore.tryGetRun(input.runId)?.model ?? undefined)
              : undefined,
          )
        : undefined;
    let contentParts: RuntimeContentPart[] = [];
    let videoNote: string | undefined;
    if (video) {
      const prepared = await videoReadParts(asset, capability, args.frames === true);
      contentParts = prepared.parts;
      videoNote = prepared.note;
    } else {
      try {
        contentParts = await resolveFileParts(parts, session.projectId, capability, imageLoader);
      } catch (error) {
        if (args.assetId && error instanceof AgentRuntimeError && error.code === "UNSUPPORTED_FILE")
          return readBytes();
        throw error;
      }
    }
    
    await bindAssets(input.sessionId, parts, session.projectId);
    await bindAssets(input.sessionId, contentParts, session.projectId);
    const warnings = contentParts.filter(p => p.type === "text" && /无法识别|无法完整识别|未提供给模型识别/.test(p.text));
    return {
      result: { asset },
      contentParts,
      displaySummary: `Read ${asset.filename} (${asset.mediaType}, ${asset.size} bytes)${videoNote ? `；${videoNote}` : ""}${warnings.length ? "；图片或流程图未被识别，详见解析提示。" : ""}`,
      artifacts: [],
    };
  },
};








async function videoReadParts(
  asset: ReturnType<typeof getAsset>,
  capability: InputCapabilities | undefined,
  forceFrames: boolean,
): Promise<{ parts: RuntimeContentPart[]; note?: string }> {
  const native = videoSupportsNative(capability, asset.mediaType);
  if (native && !forceFrames) return { parts: [{ type: "video", assetId: asset.id }] };
  if (!acceptsInputMedia(capability, "image", "image/jpeg"))
    throw new Error(
      `${asset.filename}：当前模型不能接收视频，也不能接收图片，无法提供帧序列。请选择支持视频或图片输入的模型。`,
    );
  try {
    const sheet = await videoContactSheet(asset);
    const parts: RuntimeContentPart[] = [{ type: "text", text: sheet.text }];
    for (const page of sheet.pages) {
      const rendered = await createAsset(
        asset.projectId,
        `${asset.filename}.frames.jpg`,
        page.bytes,
        page.mediaType,
      );
      parts.push(
        { type: "text", text: page.context },
        { type: "image", assetId: rendered.id, detail: "high" },
      );
    }
    return {
      parts,
      note: `帧序列联系表（${sheet.pages.length} 张）`,
    };
  } catch (error) {
    const detail =
      error instanceof VideoDecodeError
        ? `${error.message} (${error.code})`
        : (error as Error).message;
    if (native)
      return {
        parts: [{ type: "video", assetId: asset.id }],
        note: `无法生成帧序列：${detail}；已回退为直接传视频。`,
      };
    throw new Error(`无法读取视频 ${asset.filename}：${detail}`);
  }
}
