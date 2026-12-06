import type { MemoryRecord } from '../src/contracts.js';
import { normalizeSearchText } from '../src/ranking.js';
import type { EvalGroup, MemoryQueryCase } from './memory-fixtures.js';

















export const LEXICALLY_REQUIRED_GROUPS: EvalGroup[] = [
  'zh-natural',
  'zh-with-identifier',
  'identifier',
  'en',
  'mixed',
  
  'user-profile',
  'project-brief',
  'correction',
];


export function queryTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const run of normalizeSearchText(query).match(/[\p{L}\p{N}_]+/gu) ?? []) {
    if (/^[\x00-\x7f]+$/.test(run)) {
      terms.add(run);
      continue;
    }
    const chars = [...run];
    if (chars.length === 1) terms.add(chars[0]);
    for (let index = 0; index + 1 < chars.length; index += 1) {
      terms.add(chars[index] + chars[index + 1]);
    }
  }
  return [...terms];
}

export function sharesTerm(query: string, memory: MemoryRecord): boolean {
  const haystack = normalizeSearchText(`${memory.title}\n${memory.content}`);
  return queryTerms(query).some((term) => haystack.includes(term));
}

export interface UnsolvableCase {
  caseId: string;
  group: EvalGroup;
  query: string;
  missing: string[];
}

export function findUnsolvableGold(
  cases: readonly MemoryQueryCase[],
  memories: readonly MemoryRecord[],
): UnsolvableCase[] {
  const byId = new Map(memories.map((memory) => [memory.id, memory]));
  const problems: UnsolvableCase[] = [];
  for (const testCase of cases) {
    if (!LEXICALLY_REQUIRED_GROUPS.includes(testCase.group)) continue;
    const missing = testCase.gold.filter((id) => {
      const memory = byId.get(id);
      return !memory || !sharesTerm(testCase.query, memory);
    });
    if (missing.length) {
      problems.push({
        caseId: testCase.id,
        group: testCase.group,
        query: testCase.query,
        missing,
      });
    }
  }
  return problems;
}
