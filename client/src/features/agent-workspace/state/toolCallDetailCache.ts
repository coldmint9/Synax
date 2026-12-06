import type { ToolCallRecord } from "../../../adapters/transport/agentRuntime";





export interface ToolCallDescriptor {
  id: string;
  toolId: string;
  inputSummary?: string;
  outputSummary?: string;
  status?: string;
  category?: string;
  mutability?: string;
  error?: string | null;
}






export type StoredToolCallRecord = ToolCallRecord | null;





export type ToolCallRecordLoader = (
  sessionId: string,
  toolCallId: string,
) => Promise<StoredToolCallRecord>;





const TOOL_CALL_PREVIEW_CHARS = 240;


export const TOOL_CALL_PREVIEW_MARKER = Symbol("synax.tool-call-preview");

export type PreviewToolCallDescriptor = ToolCallDescriptor & {
  [TOOL_CALL_PREVIEW_MARKER]?: true;
};


interface CachedToolCallDetail {
  record: StoredToolCallRecord;
  
  bytes: number;
}

const detailCache = new Map<string, CachedToolCallDetail>();

let detailCacheBytes = 0;

let cacheVersion = 0;

const waiters = new Map<
  string,
  { promise: Promise<void>; resolve: () => void }
>();
const inflight = new Map<string, Promise<StoredToolCallRecord>>();
const settledListeners = new Set<() => void>();
let loadRecord: ToolCallRecordLoader | null = null;









const DETAIL_CACHE_MAX_ENTRIES = 64;
const DETAIL_CACHE_MAX_BYTES = 8 * 1024 * 1024;






function estimateBytes(value: unknown): number {
  const seen = new Set<unknown>();
  const pending: unknown[] = [value];
  let bytes = 0;
  while (pending.length > 0 && bytes < DETAIL_CACHE_MAX_BYTES) {
    const current = pending.pop();
    if (typeof current === "string") {
      bytes += current.length * 2;
      continue;
    }
    if (typeof current === "number") {
      bytes += 8;
      continue;
    }
    if (typeof current === "boolean") {
      bytes += 4;
      continue;
    }
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
      continue;
    }
    for (const [key, item] of Object.entries(current as Record<string, unknown>)) {
      bytes += key.length * 2;
      pending.push(item);
    }
  }
  return bytes;
}







function boundedRecord(record: StoredToolCallRecord): StoredToolCallRecord {
  if (!record?.contentParts?.length) return record;
  const bounded = { ...record };
  delete bounded.contentParts;
  return bounded;
}

function forget(toolCallId: string): boolean {
  const cached = detailCache.get(toolCallId);
  if (!cached) return false;
  detailCache.delete(toolCallId);
  detailCacheBytes -= cached.bytes;
  return true;
}


function evictColdest(keep: string): void {
  while (
    detailCache.size > 1 &&
    (detailCache.size > DETAIL_CACHE_MAX_ENTRIES ||
      detailCacheBytes > DETAIL_CACHE_MAX_BYTES)
  ) {
    const coldest = detailCache.keys().next().value;
    if (coldest === undefined || coldest === keep) return;
    forget(coldest);
  }
}

function publish(): void {
  cacheVersion += 1;
  for (const listener of settledListeners) listener();
  for (const [id, waiter] of waiters) {
    if (!detailCache.has(id)) continue;
    waiters.delete(id);
    waiter.resolve();
  }
}


export function toolCallDetailVersion(): number {
  return cacheVersion;
}

export function subscribeToolCallDetails(listener: () => void): () => void {
  settledListeners.add(listener);
  return () => {
    settledListeners.delete(listener);
  };
}


export function setToolCallRecordLoader(loader: ToolCallRecordLoader): void {
  loadRecord = loader;
}

function isPreviewOnly(record: PreviewToolCallDescriptor | undefined): boolean {
  return Boolean(record?.[TOOL_CALL_PREVIEW_MARKER]);
}

function previewText(value: string | null | undefined): string {
  return (value ?? "").slice(0, TOOL_CALL_PREVIEW_CHARS);
}

function looksClipped(value: string | null | undefined): boolean {
  return (value ?? "").length >= TOOL_CALL_PREVIEW_CHARS;
}


function descriptorNeedsDetail(record: ToolCallDescriptor): boolean {
  return (
    isPreviewOnly(record) ||
    looksClipped(record.inputSummary) ||
    looksClipped(record.outputSummary) ||
    looksClipped(record.error)
  );
}





export function toolCallDetailsSettled(id: string): Promise<void> {
  if (detailCache.has(id)) return Promise.resolve();
  const waiting = waiters.get(id);
  if (waiting) return waiting.promise;
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  waiters.set(id, { promise, resolve });
  return promise;
}





export function invalidateToolCallDetails(toolCallId: string): void {
  const hadRecord = forget(toolCallId);
  const hadRequest = inflight.delete(toolCallId);
  if (hadRecord || hadRequest) publish();
}





export function rememberToolCallDetails(
  toolCallId: string,
  record: StoredToolCallRecord,
): void {
  forget(toolCallId);
  const bounded = boundedRecord(record);
  const bytes = estimateBytes(bounded);
  detailCache.set(toolCallId, { record: bounded, bytes });
  detailCacheBytes += bytes;
  
  evictColdest(toolCallId);
  publish();
}

export function peekToolCallDetails(
  toolCallId: string,
): StoredToolCallRecord | undefined {
  return detailCache.get(toolCallId)?.record;
}

export function hasToolCallDetails(toolCallId: string): boolean {
  return detailCache.has(toolCallId);
}






export function loadToolCallDetails(
  sessionId: string,
  toolCallId: string,
): Promise<StoredToolCallRecord> {
  if (detailCache.has(toolCallId))
    return Promise.resolve(detailCache.get(toolCallId)?.record ?? null);
  const running = inflight.get(toolCallId);
  if (running) return running;
  if (!loadRecord)
    return Promise.reject(new Error("Tool call detail loader is not ready."));
  
  const request = Promise.resolve()
    .then(() => loadRecord!(sessionId, toolCallId))
    .then(
      (record) => {
        inflight.delete(toolCallId);
        rememberToolCallDetails(toolCallId, record);
        return record;
      },
      (error: unknown) => {
        inflight.delete(toolCallId);
        throw error;
      },
    );
  inflight.set(toolCallId, request);
  return request;
}


export function clearToolCallDetailCache(): void {
  if (detailCache.size === 0 && inflight.size === 0) return;
  detailCache.clear();
  detailCacheBytes = 0;
  inflight.clear();
  publish();
}


export function toolCallDescriptor(call: {
  id: string;
  toolId: string;
  inputSummary?: string | null;
  outputSummary?: string | null;
  status?: string;
  category?: string;
  mutability?: string;
  error?: string | null;
}): PreviewToolCallDescriptor {
  return {
    id: call.id,
    toolId: call.toolId,
    inputSummary: previewText(call.inputSummary),
    outputSummary: previewText(call.outputSummary ?? call.error),
    status: call.status,
    category: call.category,
    mutability: call.mutability,
    error: call.error,
    [TOOL_CALL_PREVIEW_MARKER]: true,
  };
}


export function resolveToolCallRecord<T extends ToolCallDescriptor>(
  call: T,
): T | ToolCallRecord {
  const cached = detailCache.get(call.id)?.record;
  if (!cached) return call;
  const parts = (call as { contentParts?: ToolCallRecord["contentParts"] })
    .contentParts;
  return parts?.length ? { ...cached, contentParts: parts } : cached;
}


export function needsToolCallDetails(call: ToolCallDescriptor): boolean {
  if (detailCache.has(call.id)) return false;
  return descriptorNeedsDetail(call);
}
