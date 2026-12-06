import type {
  MemoryHit,
  MemoryKind,
  MemoryRecord,
} from './contracts.js';








export const MEMORY_RANKING_ALGORITHM = 'substring-v1';

export interface MemoryRankingOptions {
  projectId: string;
  memories: readonly MemoryRecord[];
  query: string;
  kinds?: readonly MemoryKind[];
  limit?: number;
  now?: string;
}

export function normalizeSearchText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase();
}

export function tokenizeQuery(query: string): string[] {
  return normalizeSearchText(query).match(/[\p{L}\p{N}_]+/gu) ?? [];
}

export function isMemoryVisible(
  memory: MemoryRecord,
  now = new Date().toISOString(),
): boolean {
  return (
    memory.status === 'active' &&
    (!memory.expiresAt || memory.expiresAt > now)
  );
}

export function rankSubstring(options: MemoryRankingOptions): MemoryHit[] {
  const { projectId, memories, query } = options;
  const terms = tokenizeQuery(query);
  if (!terms.length) return [];
  const now = options.now ?? new Date().toISOString();
  const limit = Math.min(100, Math.max(1, options.limit ?? 20));
  const kinds = options.kinds?.length ? new Set(options.kinds) : null;
  return memories
    .filter(
      (memory) =>
        memory.projectId === projectId &&
        isMemoryVisible(memory, now) &&
        (!kinds || kinds.has(memory.kind)),
    )
    .map((memory) => {
      const text = normalizeSearchText(`${memory.title}\n${memory.content}`);
      const hits = terms.filter((term) => text.includes(term)).length;
      return {
        record: memory,
        score: hits ? hits / terms.length + memory.confidence * 0.1 : 0,
      };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.record.id.localeCompare(b.record.id))
    .slice(0, limit);
}
