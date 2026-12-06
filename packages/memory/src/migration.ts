import type { MemoryRecord } from './contracts.js';
import { memoryScopeOf } from './scope.js';




























export const LEGACY_PREFERENCE_FACET = 'preference' as const;

export interface LegacyPreferenceReclassification {
  
  records: MemoryRecord[];
  
  duplicates: MemoryRecord[];
}

export function planLegacyPreferenceReclassification(input: {
  records: readonly MemoryRecord[];
  subjectId: string;
  now: string;
}): LegacyPreferenceReclassification {
  const subjectId = input.subjectId.trim();
  const records: MemoryRecord[] = [];
  const duplicates: MemoryRecord[] = [];
  if (!subjectId) return { records, duplicates };

  
  const owned = new Set(
    input.records
      .filter(
        (record) =>
          memoryScopeOf(record) === 'user' &&
          record.subjectId === subjectId &&
          record.status === 'active',
      )
      .map((record) => record.key),
  );

  for (const record of input.records) {
    if (!isLegacyPreference(record)) continue;
    if (owned.has(record.key)) {
      duplicates.push(record);
      continue;
    }
    owned.add(record.key);
    records.push({
      ...record,
      scope: 'user',
      subjectId,
      facet: LEGACY_PREFERENCE_FACET,
      updatedAt: input.now,
    });
  }

  return { records, duplicates };
}

function isLegacyPreference(record: MemoryRecord): boolean {
  return (
    record.kind === 'preference' &&
    record.status === 'active' &&
    record.scope === undefined &&
    record.facet === undefined
  );
}
