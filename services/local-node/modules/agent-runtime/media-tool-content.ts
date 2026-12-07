import type { ToolExecutionResult } from "./contracts.js";
import { acceptsInputMedia, sessionInputCapabilities } from "./media-capabilities.js";
import { encodeForWire } from "./wire-image.js";
import { isHeicImage } from "./image-input/heic-image.js";
import { createAsset, getAsset, readAsset } from "./media-assets.js";
import { resolveFileParts } from "./file-input/index.js";
import { MAX_PARSED_CHARACTERS, isVisualDocument } from "./file-input/registry.js";
import { AgentRuntimeError } from "./runtime-errors.js";
import {
  MAX_FILE_BYTES,
  contentText,
  modalityForMime,
  type RuntimeContentPart,
} from "./content-parts.js";
export async function importToolContent(
  projectId: string,
  content: unknown,
): Promise<RuntimeContentPart[]> {
  if (!Array.isArray(content)) return [];
  const parts: RuntimeContentPart[] = [];
  for (const value of content) {
    if (!value || typeof value !== "object") continue;
    const p = value as Record<string, any>;
    if (p.type === "text" && typeof p.text === "string") {
      parts.push({ type: "text", text: p.text });
      continue;
    }
    const resource = p.type === "resource" ? p.resource : undefined;
    if (resource && typeof resource.text === "string") {
      parts.push({ type: "text", text: resource.text });
      continue;
    }
    const base64 = ["image", "audio", "video", "file"].includes(p.type)
      ? (p.data ?? (p.source?.type === "base64" ? p.source.data : undefined))
      : resource?.blob;
    if (typeof base64 === "string") {
      if (base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4)
        throw new Error(
          `Tool media exceeds ${MAX_FILE_BYTES / (1024 * 1024)} MiB.`,
        );
      const mime =
        p.mimeType ??
        p.source?.media_type ??
        resource?.mimeType ??
        "application/octet-stream";
      const filename =
        (typeof p._meta?.["synax/filename"] === "string" ? p._meta["synax/filename"] : undefined) ??
        p.name ??
        `tool-${parts.length}.${({
          "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp",
          "audio/wav": "wav", "audio/mpeg": "mp3", "application/pdf": "pdf",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
          "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
        } as Record<string, string>)[mime] ?? "bin"}`;
      const asset = await createAsset(
        projectId,
        filename,
        Buffer.from(base64, "base64"),
        mime,
      );
      parts.push({ type: modalityForMime(asset.mediaType), assetId: asset.id });
    } else if (p.type === "resource_link")
      parts.push({
        type: "text",
        text: JSON.stringify({
          type: "resource_link",
          uri: p.uri,
          name: p.name,
          mimeType: p.mimeType,
        }),
      });
  }
  
  const resolved: RuntimeContentPart[] = [];
  for (const part of parts) {
    if (part.type !== "text" && isVisualDocument(getAsset(part.assetId, projectId).mediaType))
      resolved.push(part);
    else resolved.push(...await resolveFileParts([part], projectId));
  }
  if (contentText(resolved).length > MAX_PARSED_CHARACTERS)
    throw new AgentRuntimeError(
      `输入及文件解析文字合计超过 ${MAX_PARSED_CHARACTERS} 字符，请拆分后发送。`,
      "FILE_TEXT_TOO_LARGE",
      413,
    );
  return resolved;
}
export function hasInlineMedia(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasInlineMedia);
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, any>;
  if (
    ["image", "audio", "video", "file"].includes(p.type) &&
    (typeof p.data === "string" || p.source?.type === "base64")
  )
    return true;
  if (p.type === "resource" && typeof p.resource?.blob === "string")
    return true;
  return Object.values(p).some(hasInlineMedia);
}
export function redactInlineMedia(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactInlineMedia);
  if (!value || typeof value !== "object") return value;
  const p = value as Record<string, any>;
  if (
    ["image", "audio", "video", "file"].includes(p.type) &&
    (typeof p.data === "string" || p.source?.type === "base64")
  )
    return {
      type: p.type,
      mediaType: p.mimeType ?? p.source?.media_type,
      mediaPending: true,
    };
  if (p.type === "resource" && typeof p.resource?.blob === "string")
    return { type: "resource", uri: p.resource.uri, mediaPending: true };
  return Object.fromEntries(
    Object.entries(p).map(([key, v]) => [key, redactInlineMedia(v)]),
  );
}


const TOOL_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const TOOL_IMAGE_WIRE_BYTES = 4 * 1024 * 1024;



export async function attachmentReadResult(
  result: ToolExecutionResult,
  sessionId: string,
  projectId: string,
  model?: string,
): Promise<unknown> {
  const parts = result.contentParts;
  if (!parts?.length) return result.result;
  const capability = parts.some((part) => part.type === "image")
    ? await sessionInputCapabilities(sessionId, model)
    : undefined;
  const content: Array<
    { type: "text"; text: string } |
    { type: "image"; assetId: string; filename: string; mediaType: string; data: string }
  > = [];
  let remaining = Math.min(TOOL_IMAGE_WIRE_BYTES, capability?.maxTotalBytes ?? 0);
  for (const part of parts) {
    if (part.type === "text") {
      content.push(part);
      continue;
    }
    const asset = getAsset(part.assetId, projectId);
    
    const wireType = isHeicImage(asset.mediaType) ? "image/jpeg" : asset.mediaType;
    if (
      part.type === "image" &&
      asset.size <= Math.min(TOOL_IMAGE_WIRE_BYTES * 2, capability?.maxFileBytes ?? 0) &&
      acceptsInputMedia(capability, "image", wireType) &&
      TOOL_IMAGE_TYPES.has(wireType)
    ) {
      const wire = await encodeForWire(asset.id, await readAsset(asset.id, projectId), asset.mediaType);
      const encodedSize = Math.ceil(wire.bytes.byteLength / 3) * 4;
      if (encodedSize <= remaining && acceptsInputMedia(capability, "image", wire.mediaType)) {
        remaining -= encodedSize;
        content.push({
          type: "image",
          assetId: asset.id,
          filename: asset.filename,
          mediaType: wire.mediaType,
          data: Buffer.from(wire.bytes).toString("base64"),
        });
        continue;
      }
    }
    const reference = JSON.stringify({ assetId: asset.id, filename: asset.filename });
    content.push({ type: "text", text: part.type === "video"
      ? `Video ${reference}: call media.read with frames=true to inspect stills.`
      : `Media ${reference} could not be displayed. Call media.read with byteOffset to inspect raw bytes.` });
  }
  if (content.every((part) => part.type === "text"))
    return { ...(result.result as object), content: content.map((part) => part.text).join("\n") };
  return {
    type: "content",
    value: [{ type: "text", text: JSON.stringify(result.result ?? null) }, ...content],
  };
}
