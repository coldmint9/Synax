import type { MemoryHit, MemoryKind, MemoryRecord, MemoryScope } from './contracts.js';
import { isMemoryVisible } from './ranking.js';
import { inMemoryScope } from './scope.js';
import { tokenizeForIndex } from './tokens.js';
import { isMemoryRetrievalEligible } from './quality.js';











export const BM25_RANKING_ALGORITHM = 'bm25-v2';

export const BM25_K1 = 1.2;
export const BM25_B = 0.75;
export const BM25_FIELD_WEIGHTS = {
  title: 2,
  tags: 1.5,
  content: 1,
} as const;
export const BM25_DECAY_HALFLIFE_DAYS = 180;

export const BM25_FOCUS_BOOST = 0.35;

export interface MemorySearchIndex {
  version: 1;
  records: readonly MemoryRecord[];
  
  lengths: number[];
  avgLength: number;
  
  postings: Map<string, Map<number, number>>;
  updatedAtMs: number[];
}

function accumulate(
  target: Map<string, number>,
  terms: readonly string[],
  weight: number,
): void {
  for (const term of terms) {
    target.set(term, (target.get(term) ?? 0) + weight);
  }
}

export function buildMemoryIndex(
  records: readonly MemoryRecord[],
): MemorySearchIndex {
  const eligibleRecords = records.filter(isMemoryRetrievalEligible);
  const postings = new Map<string, Map<number, number>>();
  const lengths: number[] = [];
  const updatedAtMs: number[] = [];
  let totalLength = 0;

  eligibleRecords.forEach((record, doc) => {
    const titleTerms = tokenizeForIndex(record.title);
    const tagTerms = tokenizeForIndex(record.tags.join(' '));
    const contentTerms = tokenizeForIndex(record.content);
    const weights = new Map<string, number>();
    accumulate(weights, titleTerms, BM25_FIELD_WEIGHTS.title);
    accumulate(weights, tagTerms, BM25_FIELD_WEIGHTS.tags);
    accumulate(weights, contentTerms, BM25_FIELD_WEIGHTS.content);

    for (const [term, tf] of weights) {
      let posting = postings.get(term);
      if (!posting) {
        posting = new Map();
        postings.set(term, posting);
      }
      posting.set(doc, tf);
    }

    const length = titleTerms.length + tagTerms.length + contentTerms.length;
    lengths.push(length);
    totalLength += length;
    updatedAtMs.push(Date.parse(record.updatedAt));
  });

  return {
    version: 1,
    records: eligibleRecords,
    lengths,
    avgLength: eligibleRecords.length ? totalLength / eligibleRecords.length : 0,
    postings,
    updatedAtMs,
  };
}

export interface Bm25RankingOptions {
  index: MemorySearchIndex;
  
  projectId?: string;
  
  scope?: MemoryScope;
  
  subjectId?: string;
  query: string;
  
  focusText?: string;
  kinds?: readonly MemoryKind[];
  limit?: number;
  now?: string;
  
  nowMs?: number;
}

export function rankBm25(options: Bm25RankingOptions): MemoryHit[] {
  const { index, projectId, query } = options;
  const scope: MemoryScope = options.scope ?? 'project';
  const queryWeights = new Map<string, number>();
  for (const term of tokenizeForIndex(query)) queryWeights.set(term, 1);
  if (options.focusText) {
    const focusTerms = new Set(tokenizeForIndex(options.focusText));
    for (const term of focusTerms) {
      if (queryWeights.has(term)) queryWeights.set(term, 1 + BM25_FOCUS_BOOST);
    }
  }
  if (!queryWeights.size || index.records.length === 0) return [];
  const terms = [...queryWeights.keys()];

  const nowIso = options.now ?? new Date().toISOString();
  const nowMs = options.nowMs ?? Date.parse(nowIso);
  const limit = Math.min(100, Math.max(1, options.limit ?? 20));
  const kinds = options.kinds?.length ? new Set(options.kinds) : null;
  const docCount = index.records.length;

  const scored = new Map<number, number>();
  for (const term of terms) {
    const posting = index.postings.get(term);
    if (!posting) continue;
    const df = posting.size;
    const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
    for (const [doc, tf] of posting) {
      const length = index.lengths[doc] || 1;
      const normalization =
        1 - BM25_B + BM25_B * (length / (index.avgLength || 1));
      const contribution =
        idf *
        ((tf * (BM25_K1 + 1)) / (tf + BM25_K1 * normalization)) *
        (queryWeights.get(term) ?? 1);
      scored.set(doc, (scored.get(doc) ?? 0) + contribution);
    }
  }

  const hits: MemoryHit[] = [];
  for (const [doc, raw] of scored) {
    const record = index.records[doc];
    if (!inMemoryScope(record, { scope, projectId, subjectId: options.subjectId })) continue;
    if (!isMemoryVisible(record, nowIso)) continue;
    if (!isMemoryRetrievalEligible(record)) continue;
    if (kinds && !kinds.has(record.kind)) continue;
    const ageDays = Math.max(0, (nowMs - (index.updatedAtMs[doc] || nowMs)) / 86_400_000);
    const factor =
      (0.85 + 0.15 * record.confidence) *
      Math.exp(-ageDays / BM25_DECAY_HALFLIFE_DAYS);
    hits.push({ record, score: raw * factor });
  }

  hits.sort((a, b) => b.score - a.score || a.record.id.localeCompare(b.record.id));
  return hits.slice(0, limit);
}
