import { createHash } from "node:crypto";
import type { RuntimeAsset } from "../content-parts.js";












export const MIN_INLINE_MEDIA_CHARS = 4 * 1024;

const BASE64_BODY = /^[A-Za-z0-9+/=\s]+$/;
const DATA_URL = /^data:([\w.+-]+\/[\w.+-]+)?;base64,([A-Za-z0-9+/=\s]+)$/;
const MEDIA_PART_TYPES = new Set(["image", "audio", "video", "file"]);

export interface HistoryMediaAsset {
  id: string;
  mediaType: string;
  size: number;
  filename?: string;
}

export interface HistoryMediaStripOptions {
  
  store(bytes: Buffer, filename: string, mediaType: string): Promise<HistoryMediaAsset>;
  
  cache?: Map<string, HistoryMediaAsset>;
}

export interface HistoryMediaStripResult {
  value: unknown;
  
  stripped: number;
  
  bytesSaved: number;
  
  failed: number;
}

interface StripState extends HistoryMediaStripOptions {
  cache: Map<string, HistoryMediaAsset>;
  stripped: number;
  bytesSaved: number;
  failed: number;
}


function looksBase64(text: string): boolean {
  return text.length >= MIN_INLINE_MEDIA_CHARS && BASE64_BODY.test(text);
}

function extensionFor(mediaType: string): string {
  const match = /^(\w+)\/([\w.+-]+)$/.exec(mediaType);
  if (match?.[2]) return match[2] === "jpeg" ? "jpg" : match[2].replace(/\+.*$/, "");
  return "bin";
}

function decodePayload(body: string): Buffer | null {
  const compact = body.replace(/\s+/g, "");
  if (!compact || compact.length % 4 !== 0) return null;
  const bytes = Buffer.from(compact, "base64");
  
  return bytes.length > 0 ? bytes : null;
}

async function storeReference(
  state: StripState,
  body: string,
  mediaType: string,
  filename: string | undefined,
): Promise<HistoryMediaAsset | null> {
  const bytes = decodePayload(body);
  return bytes ? storeBytes(state, bytes, mediaType, filename) : null;
}

async function storeBytes(
  state: StripState,
  bytes: Uint8Array,
  mediaType: string,
  filename: string | undefined,
): Promise<HistoryMediaAsset | null> {
  if (!bytes.length) return null;
  const digest = createHash("sha256").update(bytes).digest("hex");
  const cached = state.cache.get(digest);
  if (cached) return cached;
  try {
    const asset = await state.store(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      filename ?? `history-${digest.slice(0, 16)}.${extensionFor(mediaType)}`,
      mediaType,
    );
    state.cache.set(digest, asset);
    return asset;
  } catch {
    
    return null;
  }
}

function referenceOf(asset: HistoryMediaAsset, originalType: string): Record<string, unknown> {
  return {
    type: MEDIA_PART_TYPES.has(originalType) ? originalType : "image",
    assetId: asset.id,
    mediaType: asset.mediaType,
    bytes: asset.size,
    ...(asset.filename ? { filename: asset.filename } : {}),
    
    inline: false,
  };
}


function inlineBytes(node: Record<string, unknown>): Uint8Array | undefined {
  const source = node.source as Record<string, unknown> | undefined;
  for (const candidate of [node.data, node.image, source?.data])
    if (ArrayBuffer.isView(candidate))
      return new Uint8Array(candidate.buffer, candidate.byteOffset, candidate.byteLength);
  return undefined;
}


async function stripMediaBlock(
  node: Record<string, unknown>,
  state: StripState,
): Promise<Record<string, unknown> | null> {
  const type = typeof node.type === "string" ? node.type : "";
  if (node.assetId) return null;
  const source = node.source as Record<string, unknown> | undefined;
  
  const bytes = inlineBytes(node);
  const sourceData = typeof source?.data === "string" ? source.data : undefined;
  const directData =
    typeof node.data === "string"
      ? node.data
      : node.data && typeof node.data === "object"
        ? (node.data as Record<string, unknown>).data
        : undefined;
  const body = source?.type === "base64" ? sourceData : typeof directData === "string" ? directData : undefined;
  const encoded = body && looksBase64(body) ? body : undefined;
  if (!encoded && !bytes?.length) return null;
  const mediaType =
    (typeof node.mediaType === "string" && node.mediaType) ||
    (typeof source?.media_type === "string" && source.media_type) ||
    (typeof node.mimeType === "string" && node.mimeType) ||
    (type === "image" ? "image/png" : type === "audio" ? "audio/mpeg" : type === "video" ? "video/mp4" : "");
  if (!mediaType) return null;
  const filename = typeof node.filename === "string" ? node.filename : undefined;
  const store = encoded
    ? () => storeReference(state, encoded, mediaType, filename)
    : () => storeBytes(state, bytes!, mediaType, filename);
  const asset = (await store()) ?? (await store());
  if (!asset) {
    state.failed += 1;
    return null;
  }
  state.stripped += 1;
  state.bytesSaved += encoded ? encoded.length : bytes!.length;
  return referenceOf(asset, type);
}





async function stripTextCarrier(
  node: Record<string, unknown>,
  state: StripState,
): Promise<Record<string, unknown> | null> {
  if (node.type !== "text" || typeof node.text !== "string") return null;
  const mediaType = typeof node.mediaType === "string" ? node.mediaType : "";
  if (!mediaType || !looksBase64(node.text)) return null;
  const filename = typeof node.filename === "string" ? node.filename : undefined;
  const asset = await storeReference(state, node.text, mediaType, filename);
  if (!asset) {
    state.failed += 1;
    return null;
  }
  state.stripped += 1;
  state.bytesSaved += node.text.length;
  return { ...referenceOf(asset, "image"), mediaType: asset.mediaType };
}

async function stripString(text: string, state: StripState): Promise<unknown> {
  const dataUrl = DATA_URL.exec(text);
  if (dataUrl && looksBase64(dataUrl[2]) && dataUrl[1]) {
    const asset = await storeReference(state, dataUrl[2], dataUrl[1], undefined);
    if (asset) {
      state.stripped += 1;
      state.bytesSaved += text.length;
      return asset.id;
    }
    state.failed += 1;
    return text;
  }
  if (text.length >= MIN_INLINE_MEDIA_CHARS && (text.startsWith("{") || text.startsWith("["))) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return text;
    }
    const before = state.stripped;
    const rewritten = await stripValue(parsed, state);
    if (state.stripped === before) return text;
    return JSON.stringify(rewritten);
  }
  return text;
}

async function stripValue(value: unknown, state: StripState): Promise<unknown> {
  if (typeof value === "string") return stripString(value, state);
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) items.push(await stripValue(item, state));
    return items;
  }
  if (!value || typeof value !== "object") return value;
  const node = value as Record<string, unknown>;
  const textCarrier = await stripTextCarrier(node, state);
  if (textCarrier) return textCarrier;
  const mediaBlock = await stripMediaBlock(node, state);
  if (mediaBlock) return mediaBlock;
  const rewritten: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(node)) rewritten[key] = await stripValue(item, state);
  return rewritten;
}







export async function stripInlineHistoryMedia(
  value: unknown,
  options: HistoryMediaStripOptions,
): Promise<HistoryMediaStripResult> {
  const state: StripState = {
    ...options,
    cache: options.cache ?? new Map<string, HistoryMediaAsset>(),
    stripped: 0,
    bytesSaved: 0,
    failed: 0,
  };
  const rewritten = await stripValue(value, state);
  return { value: rewritten, stripped: state.stripped, bytesSaved: state.bytesSaved, failed: state.failed };
}


export function assetStoreOptions(
  create: (projectId: string, filename: string, bytes: Buffer, declared?: string) => Promise<RuntimeAsset>,
  projectId: string,
  cache?: Map<string, HistoryMediaAsset>,
): HistoryMediaStripOptions {
  return {
    cache,
    async store(bytes, filename, mediaType) {
      const asset = await create(projectId, filename, bytes, mediaType);
      return { id: asset.id, mediaType: asset.mediaType, size: asset.size, filename: asset.filename };
    },
  };
}
