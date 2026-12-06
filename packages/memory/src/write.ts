import { createHash } from 'node:crypto';
import type {
  CorrectionDetail,
  CorrectionEnforcement,
  CorrectionInput,
  CorrectionSeverity,
  GuardRule,
  MemoryRecord,
  MemoryWriteCandidate,
  MemoryWriteRejection,
} from './contracts.js';
import { tokenizeForIndex } from './tokens.js';









export const MAX_TITLE_CHARS = 120;
export const MAX_CONTENT_CHARS = 2000;
export const MAX_TAGS = 8;
export const MAX_CODE_BLOCK_CHARS = 500;
export const MIN_TOTAL_CHARS = 12;
export const MAX_ACTIVE_PER_PROJECT = 1500;
export const EVICT_TO = 1200;
export const MERGE_SIMILARITY = 0.5;
export const MAX_REMEDY_CHARS = 240;

export const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bghp_[A-Za-z0-9]{16,}/,
  /\bpassword\s*[:=]\s*\S+/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/,
];

const FENCED_CODE = /```[\s\S]*?```|`[^`\n]{20,}`/g;

const SEVERITY_ORDER: readonly CorrectionSeverity[] = ['low', 'medium', 'high'];
const ENFORCEMENT_ORDER: readonly CorrectionEnforcement[] = [
  'advise',
  'require',
  'block',
];

export function normalizeMemoryText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}


export function memoryKey(
  candidate: Pick<MemoryWriteCandidate, 'kind' | 'title'>,
): string {
  const entities = (candidate.title.match(/[A-Za-z0-9_.:-]{3,}/g) ?? [])
    .map((entity) => entity.toLowerCase())
    .sort()
    .join(',');
  return createHash('sha256')
    .update(`${candidate.kind}\u0000${normalizeMemoryText(candidate.title)}\u0000${entities}`)
    .digest('hex');
}

function containsSecret(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(value));
}

function hasOversizedCodeBlock(value: string): boolean {
  for (const match of value.matchAll(FENCED_CODE)) {
    if (match[0].length > MAX_CODE_BLOCK_CHARS) return true;
  }
  return false;
}

export function rejectionOf(
  candidate: Pick<MemoryWriteCandidate, 'title' | 'content' | 'tags'>,
): MemoryWriteRejection | null {
  if (candidate.title.length > MAX_TITLE_CHARS) return 'too-long';
  if (candidate.content.length > MAX_CONTENT_CHARS) return 'too-long';
  if ((candidate.tags?.length ?? 0) > MAX_TAGS) return 'too-long';
  if (normalizeMemoryText(candidate.title).length + normalizeMemoryText(candidate.content).length < MIN_TOTAL_CHARS) {
    return 'too-short';
  }
  if (containsSecret(candidate.title) || containsSecret(candidate.content)) return 'secret';
  if (hasOversizedCodeBlock(candidate.content)) return 'code-block';
  return null;
}


export function similarity(a: string, b: string): number {
  const left = new Set(tokenizeForIndex(a));
  const right = new Set(tokenizeForIndex(b));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const term of left) if (right.has(term)) shared += 1;
  return shared / (left.size + right.size - shared);
}

export function evictionScore(record: MemoryRecord, nowMs: number): number {
  const ageDays = Math.max(0, (nowMs - Date.parse(record.updatedAt)) / 86_400_000);
  return (
    record.confidence *
    Math.exp(-ageDays / 180) *
    (1 + 0.2 * Math.log(1 + record.stats.retrievals))
  );
}







export function evictionVictims(
  records: readonly MemoryRecord[],
  now: string,
  evictTo: number,
): MemoryRecord[] {
  const excess = records.length - Math.max(0, evictTo);
  if (excess <= 0) return [];
  const nowMs = Date.parse(now);
  return records
    .filter((record) => record.pinned !== true)
    .sort(
      (a, b) =>
        evictionScore(a, nowMs) - evictionScore(b, nowMs) || a.id.localeCompare(b.id),
    )
    .slice(0, excess);
}

export type MergeDecision =
  | { action: 'merged'; content: string }
  | { action: 'replaced'; supersedes: string };


export function decideMerge(
  existing: MemoryRecord,
  candidate: Pick<MemoryWriteCandidate, 'content'>,
): MergeDecision {
  const score = similarity(existing.content, candidate.content);
  if (score >= MERGE_SIMILARITY) {
    return {
      action: 'merged',
      content:
        candidate.content.length > existing.content.length
          ? candidate.content
          : existing.content,
    };
  }
  return { action: 'replaced', supersedes: existing.id };
}

export function combineConfidence(a: number, b: number): number {
  return Math.min(1, 1 - (1 - a) * (1 - b));
}



export function severityRank(value: CorrectionSeverity): number {
  const index = SEVERITY_ORDER.indexOf(value);
  return index < 0 ? 0 : index;
}

export function enforcementRank(value: CorrectionEnforcement): number {
  const index = ENFORCEMENT_ORDER.indexOf(value);
  return index < 0 ? 0 : index;
}


export function stricterSeverity(
  a: CorrectionSeverity,
  b: CorrectionSeverity,
): CorrectionSeverity {
  return severityRank(a) >= severityRank(b) ? a : b;
}

export function stricterEnforcement(
  a: CorrectionEnforcement,
  b: CorrectionEnforcement,
): CorrectionEnforcement {
  return enforcementRank(a) >= enforcementRank(b) ? a : b;
}

function longestRemedy(
  ...values: readonly (string | null | undefined)[]
): string | null {
  let chosen: string | null = null;
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    if (!chosen || trimmed.length > chosen.length) {
      chosen = trimmed.slice(0, MAX_REMEDY_CHARS);
    }
  }
  return chosen;
}

function uniqueGuardRules(
  ...values: readonly (readonly GuardRule[] | undefined)[]
): GuardRule[] {
  const seen = new Set<string>();
  const out: GuardRule[] = [];
  for (const list of values) {
    for (const rule of list ?? []) {
      if (!rule) continue;
      const key = JSON.stringify(rule);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(rule);
      if (out.length >= 8) return out;
    }
  }
  return out;
}








export function mergeCorrection(
  existing: CorrectionDetail | undefined,
  input: CorrectionInput | undefined,
  now: string,
): CorrectionDetail {
  return {
    status: input?.status ?? 'active',
    severity: stricterSeverity(existing?.severity ?? 'low', input?.severity ?? 'low'),
    cause: input?.cause ?? existing?.cause ?? 'user',
    enforcement: stricterEnforcement(
      existing?.enforcement ?? 'advise',
      input?.enforcement ?? 'advise',
    ),
    occurrences: (existing?.occurrences ?? 0) + 1,
    firstOccurredAt: existing?.firstOccurredAt ?? now,
    lastOccurredAt: now,
    remedy: longestRemedy(existing?.remedy, input?.remedy, input?.lesson),
    ...(input?.trigger ?? existing?.trigger
      ? { trigger: input?.trigger ?? existing?.trigger }
      : {}),
    ...(input?.rootCause ?? existing?.rootCause
      ? { rootCause: input?.rootCause ?? existing?.rootCause }
      : {}),
    ...(longestRemedy(existing?.violatedRule, input?.violatedRule)
      ? { violatedRule: longestRemedy(existing?.violatedRule, input?.violatedRule) }
      : {}),
    ...(longestRemedy(existing?.expected, input?.expected)
      ? { expected: longestRemedy(existing?.expected, input?.expected) }
      : {}),
    ...(longestRemedy(existing?.did, input?.did)
      ? { did: longestRemedy(existing?.did, input?.did) }
      : {}),
    ...(longestRemedy(existing?.lesson, input?.lesson)
      ? { lesson: longestRemedy(existing?.lesson, input?.lesson) }
      : {}),
    ...(uniqueGuardRules(existing?.guardRules, input?.guardRules).length
      ? { guardRules: uniqueGuardRules(existing?.guardRules, input?.guardRules) }
      : {}),
    ...(input?.evidence ?? existing?.evidence
      ? { evidence: input?.evidence ?? existing?.evidence }
      : {}),
  };
}
