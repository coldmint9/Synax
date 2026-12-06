import type { MemoryRecord, MemoryScope } from './contracts.js';









export interface MemoryScopeFilter {
  scope: MemoryScope;
  
  projectId?: string;
  
  subjectId?: string;
}

export type MemoryScopeOwner = Pick<MemoryRecord, 'projectId'> &
  Partial<Pick<MemoryRecord, 'scope' | 'subjectId'>>;

export function memoryScopeOf(record: Pick<MemoryRecord, 'scope'>): MemoryScope {
  return record.scope === 'user' ? 'user' : 'project';
}

export function memorySubjectOf(
  record: Pick<MemoryRecord, 'subjectId'>,
): string | null {
  return record.subjectId ?? null;
}


export function inMemoryScope(
  record: MemoryScopeOwner,
  filter: MemoryScopeFilter,
): boolean {
  const scope = memoryScopeOf(record);
  if (scope !== filter.scope) return false;
  if (scope === 'user') {
    if (!filter.subjectId) return false;
    return memorySubjectOf(record) === filter.subjectId;
  }
  return Boolean(filter.projectId) && record.projectId === filter.projectId;
}





export function sameMemoryOwner(
  a: MemoryScopeOwner,
  b: MemoryScopeOwner,
): boolean {
  if (memoryScopeOf(a) !== memoryScopeOf(b)) return false;
  if (memorySubjectOf(a) !== memorySubjectOf(b)) return false;
  return memoryScopeOf(a) === 'user' || a.projectId === b.projectId;
}
