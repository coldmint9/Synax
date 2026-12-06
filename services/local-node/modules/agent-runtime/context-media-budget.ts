import { isMediaPart, mediaPartWireBytes } from "./context-measure.js";















export interface MediaBudgetOptions {
  
  maxMediaBytes: number;
  
  keepRecent?: number;
}

export interface MediaBudgetResult {
  prompt: unknown[];
  
  kept: number;
  
  omitted: number;
  
  mediaBytes: number;
}

interface Found {
  node: Record<string, unknown>;
  bytes: number;
}

const DEFAULT_KEEP_RECENT = 4;


function collect(prompt: unknown[]): Found[] {
  const found: Found[] = [];
  const walk = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (value instanceof Uint8Array || value instanceof ArrayBuffer) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    const record = value as Record<string, unknown>;
    if (isMediaPart(record)) {
      found.push({ node: record, bytes: mediaPartWireBytes(record) });
      return;
    }
    for (const item of Object.values(record)) walk(item);
  };
  walk(prompt);
  return found;
}

function label(part: Record<string, unknown>): { name: string; id: string | null; size: number } {
  const asset = part["asset"];
  const assetRecord = asset && typeof asset === "object" ? (asset as Record<string, unknown>) : null;
  const name =
    (typeof part["filename"] === "string" && part["filename"]) ||
    (typeof assetRecord?.["filename"] === "string" && (assetRecord["filename"] as string)) ||
    "attachment";
  const id =
    (typeof part["assetId"] === "string" && part["assetId"]) ||
    (typeof assetRecord?.["id"] === "string" && (assetRecord["id"] as string)) ||
    null;
  const size =
    (typeof part["size"] === "number" && part["size"]) ||
    (typeof assetRecord?.["size"] === "number" && (assetRecord["size"] as number)) ||
    0;
  return { name, id, size };
}

function referenceText(part: Record<string, unknown>): string {
  const { name, id, size } = label(part);
  const sizeText = size > 0 ? `, ${Math.max(1, Math.round(size / 1024))} KB` : "";
  return `[attachment omitted from this request: ${name}${id ? ` (${id})` : ""}${sizeText}. Read it again if its content is required.]`;
}








export function applyMediaBudget(prompt: unknown[], options: MediaBudgetOptions): MediaBudgetResult {
  const all = collect(prompt);
  const keepRecent = Math.max(0, options.keepRecent ?? DEFAULT_KEEP_RECENT);
  const surviving = new Set<Found>();
  let mediaBytes = 0;
  let recent = 0;
  
  for (let index = all.length - 1; index >= 0 && recent < keepRecent; index -= 1) {
    const candidate = all[index];
    if (recent > 0 && mediaBytes + candidate.bytes > options.maxMediaBytes) break;
    surviving.add(candidate);
    mediaBytes += candidate.bytes;
    recent += 1;
  }
  if (surviving.size === all.length)
    return { prompt, kept: all.length, omitted: 0, mediaBytes };

  let seen = 0;
  const rewrite = (value: unknown): unknown => {
    if (!value || typeof value !== "object") return value;
    if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
      
      return value;
    }
    if (Array.isArray(value)) return value.map(rewrite);
    const record = value as Record<string, unknown>;
    if (isMediaPart(record)) {
      const kept = surviving.has(all[seen]);
      seen += 1;
      if (kept) return record;
      return { type: "text", text: referenceText(record) };
    }
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, rewrite(item)]));
  };
  return {
    prompt: prompt.map(rewrite),
    kept: surviving.size,
    omitted: all.length - surviving.size,
    mediaBytes,
  };
}
