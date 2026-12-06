import { stripInlineHistoryMedia, type HistoryMediaAsset } from "../backends/history-media-strip.js";













export const HISTORY_ENTITY_BUDGET = 1024 * 1024;

export const HISTORY_ENTITY_HARD_BUDGET = 3 * 1024 * 1024;

export const HISTORY_FIELD_BUDGET = 256 * 1024;

export const HISTORY_PREVIEW_CHARS = 4096;


export interface ExternalizedRef {
  externalized: true;
  assetId: string;
  
  size: number;
  
  bytes: number;
  
  json: boolean;
}


export interface EntityBudgetContext {
  sessionId: string;
  filename?: string;
  externalize(hint: string, bytes: Buffer): Promise<{ assetId: string; size: number }>;
}

export function isExternalizedRef(value: unknown): value is ExternalizedRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.externalized === true && typeof record.assetId === "string" && /^asset_[a-f0-9]{32}$/.test(record.assetId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}


export function measureValue(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value ?? null));
}


export function measureEntity(kind: string, value: unknown): number {
  return Buffer.byteLength(JSON.stringify([kind, value, []]));
}

function previewOf(value: unknown, limit = HISTORY_PREVIEW_CHARS): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

async function externalizeJson(
  context: EntityBudgetContext,
  hint: string,
  value: unknown,
  bytes: number,
): Promise<ExternalizedRef | null> {
  try {
    const stored = await context.externalize(hint, Buffer.from(JSON.stringify(value ?? null), "utf8"));
    return { externalized: true, assetId: stored.assetId, size: stored.size, bytes, json: true };
  } catch {
    
    return null;
  }
}


function mediaStore(context: EntityBudgetContext) {
  return async (bytes: Buffer, filename: string, mediaType: string): Promise<HistoryMediaAsset> => {
    const stored = await context.externalize(filename, bytes);
    return { id: stored.assetId, mediaType, size: stored.size, filename };
  };
}







export async function boundField(
  context: EntityBudgetContext,
  kind: string,
  id: string,
  value: unknown,
): Promise<unknown> {
  const bytes = measureValue(value);
  if (bytes <= HISTORY_FIELD_BUDGET) return value;
  const hint = `${kind.replace(/^runtime\./, "")}-${id}.json`;
  const ref = await externalizeJson(context, hint, value, bytes);
  if (ref) return { ...ref, preview: previewOf(value) };
  return { externalized: false, bytes, preview: previewOf(value) };
}

async function boundMessage(
  context: EntityBudgetContext,
  value: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const next: Record<string, unknown> = { ...value };
  const id = typeof value.id === "string" ? value.id : "message";
  let metadata: Record<string, unknown> | undefined = isRecord(value.metadata) ? { ...value.metadata } : undefined;
  const content = typeof value.content === "string" ? value.content : undefined;
  if (content && content.length > HISTORY_FIELD_BUDGET) {
    const ref = await externalizeJson(context, `message-${id}.txt`, content, content.length);
    next.content = previewOf(content);
    
    metadata = {
      ...(metadata ?? {}),
      contentRef: ref ?? { externalized: false, bytes: content.length, preview: previewOf(content) },
    };
  }
  if (metadata?.rustMessage !== undefined) {
    const replayBytes = measureValue(metadata.rustMessage);
    if (replayBytes > HISTORY_FIELD_BUDGET) {
      const ref = await externalizeJson(context, `message-${id}-replay.json`, metadata.rustMessage, replayBytes);
      const { rustMessage: _moved, ...rest } = metadata;
      metadata = ref ? { ...rest, rustMessageRef: ref } : { ...rest, rustMessageOmitted: true };
    }
  }
  if (metadata) next.metadata = metadata;
  return next;
}

async function boundToolCall(
  context: EntityBudgetContext,
  value: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const next: Record<string, unknown> = { ...value };
  const id = typeof value.id === "string" ? value.id : "tool";
  for (const key of ["inputRef", "outputRef"] as const) {
    if (next[key] === undefined) continue;
    next[key] = await boundField(context, "runtime.tool_call", `${id}-${key}`, next[key]);
  }
  return next;
}


function boundWork(value: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...value };
  for (const key of ["requirements", "evidence", "verifications", "changedPaths"] as const) {
    const list = next[key];
    if (!Array.isArray(list) || list.length <= 50) continue;
    next[`${key}Omitted`] = list.length - 50;
    next[key] = list.slice(-50);
  }
  return next;
}

async function stubOf(
  context: EntityBudgetContext,
  kind: string,
  value: Record<string, unknown>,
  originalBytes: number,
): Promise<Record<string, unknown>> {
  const id = typeof value.id === "string" ? value.id : undefined;
  const sessionId = typeof value.sessionId === "string" ? value.sessionId : context.sessionId;
  const ref = await externalizeJson(context, `${kind.replace(/^runtime\./, "")}-${id ?? "record"}.json`, value, originalBytes);
  return {
    ...(id ? { id } : {}),
    sessionId,
    historyStub: true,
    originalBytes,
    preview: previewOf(value, 1024),
    ...(ref ? { bodyRef: ref } : {}),
  };
}




export async function boundHistoryEntity(
  context: EntityBudgetContext,
  kind: string,
  value: unknown,
): Promise<unknown> {
  const measured = measureEntity(kind, value);
  if (measured <= HISTORY_ENTITY_BUDGET) return value;
  if (!isRecord(value)) {
    const ref = await externalizeJson(context, `${kind.replace(/^runtime\./, "")}.json`, value, measured);
    return ref ?? { historyStub: true, originalBytes: measured, preview: previewOf(value, 1024) };
  }

  
  const stripped = await stripInlineHistoryMedia(value, { store: mediaStore(context) });
  let current = stripped.value;
  if (measureEntity(kind, current) <= HISTORY_ENTITY_BUDGET) return current;
  if (!isRecord(current)) current = value;

  if (kind === "runtime.message") current = await boundMessage(context, current as Record<string, unknown>);
  else if (kind === "runtime.tool_call") current = await boundToolCall(context, current as Record<string, unknown>);
  else if (kind === "runtime.work") current = boundWork(current as Record<string, unknown>);

  if (measureEntity(kind, current) <= HISTORY_ENTITY_HARD_BUDGET) return current;
  return stubOf(context, kind, value, measured);
}
