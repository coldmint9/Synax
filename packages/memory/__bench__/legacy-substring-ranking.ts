import type {
  MemoryHit,
  MemoryKind,
  MemoryRecord,
} from '../src/contracts.js';













export function legacySubstringSearch(
  projectId: string,
  memories: readonly MemoryRecord[],
  query: string,
  filter: { kinds?: readonly MemoryKind[]; limit?: number } = {},
  now: string = new Date().toISOString(),
): MemoryHit[] {
  const terms = query.normalize('NFKC').toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (!terms.length) return [];
  return memories
    .filter(
      (memory) =>
        memory.status === 'active' &&
        (!memory.expiresAt || memory.expiresAt > now) &&
        (!filter.kinds?.length || filter.kinds.includes(memory.kind)),
    )
    .map((memory) => {
      const text = `${memory.title}\n${memory.content}`.normalize('NFKC').toLocaleLowerCase();
      const hits = terms.filter((term) => text.includes(term)).length;
      return {
        record: memory,
        score: hits ? hits / terms.length + memory.confidence * 0.1 : 0,
      };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.record.id.localeCompare(b.record.id))
    .slice(0, Math.min(100, Math.max(1, filter.limit ?? 20)));
}
