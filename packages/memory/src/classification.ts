import type { MemoryFacet, MemoryKind, MemoryScope } from './contracts.js';

export interface MemoryClassification {
  scope: MemoryScope;
  facet?: MemoryFacet;
}














const BY_KIND: Record<MemoryKind, MemoryClassification> = {
  preference: { scope: 'user', facet: 'preference' },
  convention: { scope: 'project', facet: 'convention' },
  decision: { scope: 'project', facet: 'decision' },
  pattern: { scope: 'project' },
  risk: { scope: 'project' },
  insight: { scope: 'project' },
  correction: { scope: 'project' },
};

export function classifyMemory(kind: MemoryKind): MemoryClassification {
  return BY_KIND[kind] ?? { scope: 'project' };
}
