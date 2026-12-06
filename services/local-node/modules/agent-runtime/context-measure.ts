import { createHash, randomUUID } from "node:crypto";
import { decode, runtimeClient } from "./sidecar/runtime-repository.js";







export const MEASURE_FRAME_BUDGET_BYTES = 768 * 1024;

const MEASURE_ENVELOPE_BYTES = 4 * 1024;

const MEASURE_REQUEST_TOKENS = 3;








const MEASURE_CACHE_LIMIT = 4096;
const messageCache = new Map<string, number>();


const headCache = new Map<string, { system: number; tools: number }>();


const aggregateCache = new Map<string, number>();


let perMessageSupported: boolean | undefined;


export function clearMeasureCache(): void {
  messageCache.clear();
  headCache.clear();
  aggregateCache.clear();
  perMessageSupported = undefined;
}

function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.size >= MEASURE_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
}

const MEDIA_TYPES = new Set(["image", "file", "document", "audio", "video", "attachment", "image_url", "input_image", "output_image", "input_file", "input_audio", "image-data", "file-data", "file-url"]);


function accountingProjection(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if ("type" in value && MEDIA_TYPES.has(String(value.type))) return { type: "retained-attachment" };
  if (Array.isArray(value)) return value.map(accountingProjection);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, accountingProjection(item)]));
}

export interface ContextMeasureInput {
  sessionId: string;
  systemPrompt: string;
  tools: unknown[];
  prompt: unknown[];
  signal?: AbortSignal;
  
  frameBudgetBytes?: number;
}


export type MeasureGroup = { prompt: unknown[]; tools: unknown[] };
type Composition = { system: number; messages: number; tools: number };






export function measureGroups(
  input: Pick<ContextMeasureInput, "systemPrompt" | "tools">,
  prompt: unknown[],
  frameBudgetBytes = MEASURE_FRAME_BUDGET_BYTES,
): MeasureGroup[] {
  const groups: MeasureGroup[] = [];
  let group: MeasureGroup = { prompt: [{ role: "system", content: input.systemPrompt }], tools: input.tools ?? [] };
  let bytes = Buffer.byteLength(JSON.stringify(input.systemPrompt)) +
    Buffer.byteLength(JSON.stringify(input.tools ?? [])) + MEASURE_ENVELOPE_BYTES;
  for (const message of prompt) {
    const projected = accountingProjection(message);
    const size = Buffer.byteLength(JSON.stringify(projected)) + 1;
    
    if (group.prompt.length > 1 && bytes + size > frameBudgetBytes) {
      groups.push(group);
      group = { prompt: [], tools: [] };
      bytes = MEASURE_ENVELOPE_BYTES;
    }
    group.prompt.push(projected);
    bytes += size;
  }
  groups.push(group);
  return groups;
}

type PendingMessage = { projected: unknown; role: string; key?: string; bytes: number };


function frames(rows: PendingMessage[], budget: number): PendingMessage[][] {
  const groups: PendingMessage[][] = [];
  let group: PendingMessage[] = [];
  let bytes = MEASURE_ENVELOPE_BYTES;
  for (const row of rows) {
    if (group.length && bytes + row.bytes > budget) {
      groups.push(group);
      group = [];
      bytes = MEASURE_ENVELOPE_BYTES;
    }
    group.push(row);
    bytes += row.bytes;
  }
  if (group.length) groups.push(group);
  return groups;
}











export async function measureContextPrompt(input: ContextMeasureInput): Promise<number> {
  const style = input.frameBudgetBytes ?? MEASURE_FRAME_BUDGET_BYTES;
  if (perMessageSupported === false) return measureAggregate(input, style);
  const tools = input.tools ?? [];
  const systemEntry = accountingProjection({ role: "system", content: input.systemPrompt });
  const headKey = createHash("sha256")
    .update(JSON.stringify([style, systemEntry, accountingProjection(tools)]))
    .digest("hex");

  let head = headCache.get(headKey);
  let system = 0;
  let messages = 0;
  const pending: PendingMessage[] = [];
  for (const message of input.prompt) {
    const projected = accountingProjection(message) as Record<string, unknown>;
    const role = String(projected?.["role"] ?? "");
    
    const key = Array.isArray(projected?.["continuationMessages"])
      ? undefined
      : createHash("sha256").update(JSON.stringify([style, projected])).digest("hex");
    const cached = key ? messageCache.get(key) : undefined;
    if (cached !== undefined) {
      if (role === "system") system += cached;
      else messages += cached;
      continue;
    }
    pending.push({
      projected, role, key,
      bytes: Buffer.byteLength(JSON.stringify(projected)) + 1,
    });
  }

  if (!head) {
    input.signal?.throwIfAborted();
    const measured = decode<Composition>(await runtimeClient().historyCommand({
      sessionId: input.sessionId, requestId: randomUUID(), operation: "context_measure",
      payload: { prompt: [systemEntry], tools },
    }));
    head = { system: measured.system, tools: measured.tools };
    remember(headCache, headKey, head);
  }

  for (const group of frames(pending, style)) {
    input.signal?.throwIfAborted();
    const measured = decode<Composition & { perMessage?: number[] }>(
      await runtimeClient().historyCommand({
        sessionId: input.sessionId, requestId: randomUUID(), operation: "context_measure",
        payload: { prompt: group.map(row => row.projected), tools: [], perMessage: true },
      }),
    );
    if (!measured.perMessage) {
      perMessageSupported = false;
      return measureAggregate(input, style);
    }
    const counts = measured.perMessage;
    for (let offset = 0; offset < group.length; offset += 1) {
      const row = group[offset];
      const count = counts[offset];
      if (typeof count !== "number")
        throw new Error("Runtime sidecar did not report a per-message count.");
      if (row.role === "system") system += count;
      else messages += count;
      if (row.key) remember(messageCache, row.key, count);
    }
  }

  input.signal?.throwIfAborted();
  perMessageSupported ??= true;
  return head.system + system + messages + head.tools + MEASURE_REQUEST_TOKENS;
}



async function measureAggregate(input: ContextMeasureInput, style: number): Promise<number> {
  const groups = measureGroups(input, input.prompt, style);
  const key = createHash("sha256").update(JSON.stringify([style, groups])).digest("hex");
  const cached = aggregateCache.get(key);
  if (cached !== undefined) {
    input.signal?.throwIfAborted();
    return cached;
  }
  let system = 0;
  let messages = 0;
  let tools = 0;
  let first = true;
  for (const group of groups) {
    input.signal?.throwIfAborted();
    const measured = decode<Composition>(await runtimeClient().historyCommand({
      sessionId: input.sessionId, requestId: randomUUID(), operation: "context_measure",
      payload: { prompt: group.prompt, tools: group.tools },
    }));
    if (first) {
      tools = measured.tools;
      first = false;
    }
    system += measured.system;
    messages += measured.messages;
  }
  input.signal?.throwIfAborted();
  const total = system + messages + tools + MEASURE_REQUEST_TOKENS;
  remember(aggregateCache, key, total);
  return total;
}


const MEDIA_JSON_OVERHEAD_BYTES = 128;
const MEDIA_SENTINEL = "__wire_media__";

export interface WireUsage {
  
  total: number;
  media: number;
  text: number;
  attachments: number;
}

function rawBytes(value: unknown): number | null {
  if (value instanceof Uint8Array) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  return null;
}


function mediaPayloadBytes(part: Record<string, unknown>): number {
  const source = part["source"];
  const nested = source && typeof source === "object" ? (source as Record<string, unknown>) : null;
  const candidates = [part["data"], part["image"], nested?.["data"], nested?.["url"], part["bytes"]];
  for (const candidate of candidates) {
    const bytes = rawBytes(candidate);
    if (bytes !== null) return Math.ceil((bytes * 4) / 3);
  }
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate) continue;
    const marker = candidate.indexOf(";base64,");
    if (marker >= 0) return candidate.length - marker - ";base64,".length;
    if (candidate.length > 64 && /^[A-Za-z0-9+/=\s]+$/.test(candidate))
      return candidate.replace(/\s/g, "").length;
    return Buffer.byteLength(candidate);
  }
  const declared = typeof part["size"] === "number" ? part["size"] : nested?.["size"];
  const asset = part["asset"];
  const assetSize = asset && typeof asset === "object" ? (asset as Record<string, unknown>)["size"] : undefined;
  const size = typeof declared === "number" ? declared : typeof assetSize === "number" ? assetSize : 0;
  return Math.ceil((size * 4) / 3);
}













export function measureWireBytes(input: {
  systemPrompt?: string;
  tools?: unknown[];
  prompt: unknown[];
}): WireUsage {
  let media = 0;
  let attachments = 0;
  let sentinelChars = 0;
  const project = (value: unknown): unknown => {
    if (!value || typeof value !== "object") return value;
    const bytes = rawBytes(value);
    if (bytes !== null) {
      media += Math.ceil((bytes * 4) / 3);
      sentinelChars += MEDIA_SENTINEL.length;
      return MEDIA_SENTINEL;
    }
    if (Array.isArray(value)) return value.map(project);
    const record = value as Record<string, unknown>;
    if (isMediaPart(record)) {
      media += mediaPartWireBytes(record);
      attachments += 1;
      sentinelChars += MEDIA_SENTINEL.length;
      return MEDIA_SENTINEL;
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => [key, project(item)]),
    );
  };
  const serialized = Buffer.byteLength(
    JSON.stringify({
      system: input.systemPrompt ?? "",
      tools: input.tools ?? [],
      prompt: input.prompt.map(project),
    }),
  );
  const total = serialized - sentinelChars + media;
  return { total, media, text: total - media, attachments };
}


export function isMediaPart(value: Record<string, unknown>): boolean {
  return typeof value["type"] === "string" && MEDIA_TYPES.has(value["type"]);
}


export function mediaPartWireBytes(part: Record<string, unknown>): number {
  return mediaPayloadBytes(part) + MEDIA_JSON_OVERHEAD_BYTES;
}
