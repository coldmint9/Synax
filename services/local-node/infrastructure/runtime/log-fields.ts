import { createHash } from 'node:crypto';






export const LOG_TEXT_MAX_CHARS = 256;
export const LOG_CONTEXT_MAX_CHARS = 2048;
export const LOG_ARRAY_MAX_ITEMS = 20;
export const LOG_OBJECT_MAX_KEYS = 20;
export const LOG_MAX_DEPTH = 4;
export const LOG_STACK_MAX_FRAMES = 3;
export const LOG_SPAN_PATH_MAX_CHARS = 120;


const REFERENCE_KEY =
  /(^id$|_id$|Id$|^(event|stage|phase|route|path|method|status|step|code|target|source|version|level|kind|name|resource|operation|model|outcome|reason|ms|count|pid|sidecarPid|generation|tool_call_id|provider_request_id|readId)$|duration|_ms$|Ms$|^span_)/;

const ERROR_KEYS = ['err', 'error', 'cause'] as const;

function digest(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return createHash('sha256').update(text).digest('hex').slice(0, 8);
}

function truncate(text: string, limit = LOG_TEXT_MAX_CHARS): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…(+${text.length - limit} chars, sha256:${digest(text)})`;
}

function isErrorLike(value: unknown): value is { name: string; message: string; stack?: unknown } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as { name?: unknown; message?: unknown; stack?: unknown };
  return typeof candidate.name === 'string'
    && typeof candidate.message === 'string'
    && (candidate.stack === undefined || typeof candidate.stack === 'string');
}


function stackHead(stack: unknown): string[] | undefined {
  if (typeof stack !== 'string' || !stack) return undefined;
  return stack
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .slice(0, LOG_STACK_MAX_FRAMES);
}

function shapeError(error: { name: string; message: string; stack?: unknown }): Record<string, unknown> {
  const shaped: Record<string, unknown> = {
    kind: 'error',
    name: error.name,
    message: truncate(error.message, 200),
  };
  const frames = stackHead(error.stack);
  if (frames) shaped.stack = frames;
  for (const [key, value] of Object.entries(error as Record<string, unknown>)) {
    if (key === 'name' || key === 'message' || key === 'stack' || key === 'kind') continue;
    shaped[key] = shapeValue(value, 1);
  }
  return shaped;
}


function collapseSpans(spans: unknown[]): Record<string, unknown> {
  const names = spans.map((span) => {
    const name = span && typeof span === 'object' ? (span as { name?: unknown }).name : undefined;
    return typeof name === 'string' && name ? name : 'span';
  });
  const path = names.join('/');
  return {
    span_count: spans.length,
    span_path: truncate(path, LOG_SPAN_PATH_MAX_CHARS),
  };
}

function shapeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value;
  switch (typeof value) {
    case 'string':
      return truncate(value);
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    case 'function':
    case 'symbol':
      return String(value);
    default:
      break;
  }

  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    if (value.length > LOG_ARRAY_MAX_ITEMS) {
      return { kind: 'list', count: value.length, sha256: digest(value) };
    }
    return value.map((item) => shapeValue(item, depth + 1));
  }
  if (isErrorLike(value)) return shapeError(value);

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (depth >= LOG_MAX_DEPTH || keys.length > LOG_OBJECT_MAX_KEYS) {
    return { kind: 'object', keys: keys.length, sha256: digest(record) };
  }
  const shaped: Record<string, unknown> = {};
  for (const key of keys) shaped[key] = shapeValue(record[key], depth + 1);
  return shaped;
}

function isReferenceKey(key: string): boolean {
  return REFERENCE_KEY.test(key) || (ERROR_KEYS as readonly string[]).includes(key);
}





export function shapeLogContext(context: Record<string, unknown>): Record<string, unknown> {
  const shaped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    if (key === 'spans' && Array.isArray(value) && value.length > 0) {
      Object.assign(shaped, collapseSpans(value));
      continue;
    }
    shaped[key] = shapeValue(value, 0);
  }

  const serialized = JSON.stringify(shaped);
  if (serialized.length <= LOG_CONTEXT_MAX_CHARS) return shaped;

  
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(shaped)) {
    if (isReferenceKey(key)) kept[key] = value;
  }
  kept.elided = { keys: Object.keys(shaped).length, bytes: serialized.length, sha256: digest(serialized) };
  return kept;
}
