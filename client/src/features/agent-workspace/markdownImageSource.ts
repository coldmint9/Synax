


















export interface MarkdownImageSource {
  
  url: string;
  
  width?: number;
  height?: number;
}

interface CacheEntry extends MarkdownImageSource {
  bytes: number;
}



const BUDGET_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 64;

const MIN_ENTRIES = 8;

const entries = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<MarkdownImageSource>>();

const mounts = new Map<string, number>();
let bytes = 0;

function drop(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  bytes -= entry.bytes;
  URL.revokeObjectURL(entry.url);
}

function evict(): void {
  while (
    entries.size > MIN_ENTRIES &&
    (entries.size > MAX_ENTRIES || bytes > BUDGET_BYTES)
  ) {
    let victim: string | undefined;
    for (const key of entries.keys()) {
      if (!mounts.has(key)) {
        victim = key;
        break;
      }
    }
    if (!victim) return;
    drop(victim);
  }
}

function remember(key: string, source: MarkdownImageSource, size: number): void {
  
  if (size > BUDGET_BYTES) return;
  drop(key);
  entries.set(key, { ...source, bytes: size });
  bytes += size;
  evict();
}

async function intrinsicSize(
  blob: Blob,
): Promise<{ width?: number; height?: number }> {
  if (typeof createImageBitmap !== "function") return {};
  try {
    const bitmap = await createImageBitmap(blob);
    const size =
      bitmap.width > 0 && bitmap.height > 0
        ? { width: bitmap.width, height: bitmap.height }
        : {};
    bitmap.close();
    return size;
  } catch {
    return {};
  }
}


export function peekMarkdownImageSource(
  key: string,
): MarkdownImageSource | undefined {
  return entries.get(key);
}








export function loadMarkdownImageSource(
  key: string,
  load: () => Promise<Blob>,
): Promise<MarkdownImageSource> {
  const cached = entries.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = inflight.get(key);
  if (pending) return pending;

  const request = load()
    .then(async (blob) => {
      const source: MarkdownImageSource = {
        url: URL.createObjectURL(blob),
        ...(await intrinsicSize(blob)),
      };
      remember(key, source, blob.size);
      return source;
    })
    .finally(() => {
      if (inflight.get(key) === request) inflight.delete(key);
    });
  inflight.set(key, request);
  return request;
}


export function retainMarkdownImageSource(key: string): void {
  mounts.set(key, (mounts.get(key) ?? 0) + 1);
}

export function releaseMarkdownImageSource(key: string): void {
  const count = (mounts.get(key) ?? 0) - 1;
  if (count > 0) mounts.set(key, count);
  else mounts.delete(key);
}


export function clearMarkdownImageSources(): void {
  inflight.clear();
  mounts.clear();
  for (const key of [...entries.keys()]) drop(key);
  bytes = 0;
}
