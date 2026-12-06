import type { ContextSection, ContextSectionId, MemoryRecord } from './contracts.js';
import type { TokenCounter } from './ports.js';
import { approximateTokens } from './ports.js';
import { isMemoryRetrievalEligible } from './quality.js';
import { isMemoryVisible } from './ranking.js';












export const PROJECTION_ITEM_CHARS = 120;


export const PROJECTION_MIN_CONFIDENCE = 0.7;

export interface ProjectionInput {
  records: readonly MemoryRecord[];
  budgetTokens: number;
  
  now?: string;
  counter?: TokenCounter;
  itemChars?: number;
  
  heading?: boolean;
}

export interface ProjectionEntry {
  record: MemoryRecord;
  text: string;
}

export interface RenderedProjection {
  content: string;
  ids: string[];
  tokens: number;
}


export function compareProjectionRecords(a: MemoryRecord, b: MemoryRecord): number {
  const pinned = (b.pinned === true ? 1 : 0) - (a.pinned === true ? 1 : 0);
  if (pinned) return pinned;
  if (b.confidence !== a.confidence) return b.confidence - a.confidence;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
  return a.id.localeCompare(b.id);
}


export const STANDING_MIN_SESSIONS = 2;








export function isEstablishedMemory(record: MemoryRecord): boolean {
  if (record.origin.source !== 'distilled' || record.pinned === true) return true;
  return (record.seenIn?.length ?? 0) >= STANDING_MIN_SESSIONS;
}






export function isProjectionEligible(record: MemoryRecord, now: string): boolean {
  if (!isMemoryVisible(record, now)) return false;
  if (!isMemoryRetrievalEligible(record) || !isEstablishedMemory(record)) return false;
  return record.pinned === true || record.confidence >= PROJECTION_MIN_CONFIDENCE;
}


export function collapseLine(value: string, maxChars = PROJECTION_ITEM_CHARS): string {
  const single = value.replace(/\s+/gu, ' ').trim();
  return single.length > maxChars ? single.slice(0, maxChars) : single;
}






export function renderProjection(
  entries: readonly ProjectionEntry[],
  input: ProjectionInput,
  reservedTokens = 0,
): RenderedProjection | null {
  const counter = input.counter ?? approximateTokens;
  const itemChars = input.itemChars ?? PROJECTION_ITEM_CHARS;
  const lines: string[] = [];
  const ids: string[] = [];
  let tokens = reservedTokens;
  for (const entry of entries) {
    const line = collapseLine(entry.text, itemChars);
    if (!line) continue;
    const cost = counter(line);
    if (tokens + cost > input.budgetTokens) break;
    lines.push(line);
    ids.push(entry.record.id);
    tokens += cost;
  }
  if (!lines.length) return null;
  return { content: lines.join('\n'), ids, tokens };
}


export function renderSection(
  id: ContextSectionId,
  label: string,
  entries: readonly ProjectionEntry[],
  input: ProjectionInput,
): ContextSection | null {
  const counter = input.counter ?? approximateTokens;
  const headingTokens = input.heading ? counter(label) : 0;
  const body = renderProjection(entries, input, input.heading ? headingTokens : 0);
  if (!body) return null;
  return {
    id,
    label,
    content: input.heading ? `${label}\n${body.content}` : body.content,
    tokens: body.tokens,
    ids: body.ids,
  };
}
