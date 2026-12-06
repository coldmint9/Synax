import { getAsset, readAsset } from "../media-assets.js";
import { encodeForWire } from "../wire-image.js";













const MEDIA_PART_TYPES = new Set(["image", "audio", "video", "file", "document"]);

export interface HistoryMediaReplayOptions {
  
  read(assetId: string): Promise<Uint8Array | null>;
}

type ReadCache = Map<string, Promise<Uint8Array | null>>;

function referenceOf(
  value: unknown,
): { assetId: string; node: Record<string, unknown> } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const node = value as Record<string, unknown>;
  if (typeof node.type !== "string" || !MEDIA_PART_TYPES.has(node.type)) return null;
  if (typeof node.assetId !== "string") return null;
  
  if (node.data !== undefined || node.image !== undefined || node.source !== undefined)
    return null;
  return { assetId: node.assetId, node };
}

function bytesOf(
  assetId: string,
  options: HistoryMediaReplayOptions,
  cache: ReadCache,
): Promise<Uint8Array | null> {
  const cached = cache.get(assetId);
  if (cached) return cached;
  const pending = options.read(assetId).catch(() => null);
  cache.set(assetId, pending);
  return pending;
}

async function materialize(
  found: { assetId: string; node: Record<string, unknown> },
  options: HistoryMediaReplayOptions,
  cache: ReadCache,
): Promise<unknown> {
  const { assetId, node } = found;
  const mediaType = typeof node.mediaType === "string" ? node.mediaType : undefined;
  const filename = typeof node.filename === "string" ? node.filename : undefined;
  const bytes = mediaType ? await bytesOf(assetId, options, cache) : null;
  if (!bytes?.length)
    return {
      type: "text",
      text: `[Media ${JSON.stringify({ assetId, ...(filename ? { filename } : {}) })} is no longer readable. Read the file again if its content is required.]`,
    };
  
  const wire = await encodeForWire(assetId, bytes, mediaType);
  return {
    type: node.type,
    data: wire.bytes,
    mediaType: wire.mediaType,
    ...(filename ? { filename } : {}),
    ...(node.providerOptions ? { providerOptions: node.providerOptions } : {}),
  };
}

async function restore(
  value: unknown,
  options: HistoryMediaReplayOptions,
  cache: ReadCache,
): Promise<unknown> {
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) items.push(await restore(item, options, cache));
    return items;
  }
  if (ArrayBuffer.isView(value)) return value;
  if (!value || typeof value !== "object") return value;
  const found = referenceOf(value);
  if (found) return materialize(found, options, cache);
  const rewritten: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>))
    rewritten[key] = await restore(item, options, cache);
  return rewritten;
}






export async function restoreHistoryMedia(
  value: unknown,
  options: HistoryMediaReplayOptions,
  cache: ReadCache = new Map(),
): Promise<unknown> {
  return restore(value, options, cache);
}


export const REPLAY_CACHE_BYTES = 32 * 1024 * 1024;


function boundedBytes(budgetBytes: number) {
  const retained = new Map<string, Uint8Array>();
  let held = 0;
  return {
    get(assetId: string): Uint8Array | undefined {
      const bytes = retained.get(assetId);
      if (!bytes) return undefined;
      retained.delete(assetId);
      retained.set(assetId, bytes);
      return bytes;
    },
    set(assetId: string, bytes: Uint8Array): void {
      if (bytes.length > budgetBytes) return;
      const previous = retained.get(assetId);
      if (previous) {
        held -= previous.length;
        retained.delete(assetId);
      }
      while (held + bytes.length > budgetBytes && retained.size) {
        const oldest = retained.keys().next().value!;
        held -= retained.get(oldest)!.length;
        retained.delete(oldest);
      }
      retained.set(assetId, bytes);
      held += bytes.length;
    },
  };
}








export function historyMediaReplay(
  projectId: string | undefined,
  budgetBytes = REPLAY_CACHE_BYTES,
): HistoryMediaReplayOptions {
  const cache = boundedBytes(budgetBytes);
  return {
    async read(assetId) {
      const cached = cache.get(assetId);
      if (cached) return cached;
      let bytes: Uint8Array;
      try {
        getAsset(assetId, projectId);
        bytes = await readAsset(assetId, projectId);
      } catch {
        return null;
      }
      if (!bytes.length) return null;
      cache.set(assetId, bytes);
      return bytes;
    },
  };
}
