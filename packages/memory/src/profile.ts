import type {
  ContextSection,
  MemoryFacet,
  MemoryRecord,
} from './contracts.js';
import type { TokenCounter } from './ports.js';
import { systemClock } from './ports.js';
import {
  PROJECTION_ITEM_CHARS,
  collapseLine,
  compareProjectionRecords,
  isProjectionEligible,
  renderSection,
} from './projection.js';
import type { ProjectionEntry, ProjectionInput } from './projection.js';
import { memoryScopeOf } from './scope.js';

















export const USER_PROFILE_SECTION_ID = 'user-profile' as const;
export const PROJECT_BRIEF_SECTION_ID = 'project-brief' as const;
export const USER_PROFILE_LABEL = '用户画像';
export const PROJECT_BRIEF_LABEL = '项目简报';
export const USER_PROFILE_BUDGET_TOKENS = 300;
export const PROJECT_BRIEF_BUDGET_TOKENS = 400;
export const FACET_MAX_ITEMS = 3;





export const USER_PROFILE_FACETS: readonly MemoryFacet[] = [
  'identity',
  'preference',
  'expertise',
  'workflow',
  'constraint',
];

export const PROJECT_BRIEF_FACETS: readonly MemoryFacet[] = [
  'decision',
  'convention',
  'risk',
  'constraint',
];

export interface ProfileProjectionInput {
  records: readonly MemoryRecord[];
  budgetTokens?: number;
  
  now?: string;
  counter?: TokenCounter;
  itemChars?: number;
  
  heading?: boolean;
  
  subjectId?: string;
  
  projectId?: string;
}


export function projectUserProfile(
  input: ProfileProjectionInput,
): ContextSection | null {
  if (!input.subjectId) return null;
  const subjectId = input.subjectId;
  const records = input.records.filter(
    (record) =>
      memoryScopeOf(record) === 'user' && record.subjectId === subjectId,
  );
  return projectFacets(
    USER_PROFILE_SECTION_ID,
    USER_PROFILE_LABEL,
    USER_PROFILE_FACETS,
    records,
    input,
    USER_PROFILE_BUDGET_TOKENS,
  );
}


export function projectProjectBrief(
  input: ProfileProjectionInput,
): ContextSection | null {
  if (!input.projectId) return null;
  const projectId = input.projectId;
  const records = input.records.filter(
    (record) =>
      memoryScopeOf(record) === 'project' && record.projectId === projectId,
  );
  return projectFacets(
    PROJECT_BRIEF_SECTION_ID,
    PROJECT_BRIEF_LABEL,
    PROJECT_BRIEF_FACETS,
    records,
    input,
    PROJECT_BRIEF_BUDGET_TOKENS,
  );
}

function projectFacets(
  id: typeof USER_PROFILE_SECTION_ID | typeof PROJECT_BRIEF_SECTION_ID,
  label: string,
  facets: readonly MemoryFacet[],
  records: readonly MemoryRecord[],
  input: ProfileProjectionInput,
  defaultBudget: number,
): ContextSection | null {
  const now = input.now ?? systemClock.now();
  const entries = orderByFacet(facets, records, now);
  if (!entries.length) return null;
  const projection: ProjectionInput = {
    records,
    budgetTokens: input.budgetTokens ?? defaultBudget,
    now,
    itemChars: input.itemChars ?? PROJECTION_ITEM_CHARS,
    heading: input.heading !== false,
    ...(input.counter ? { counter: input.counter } : {}),
  };
  return renderSection(id, label, entries, projection);
}





export function orderByFacet(
  facets: readonly MemoryFacet[],
  records: readonly MemoryRecord[],
  now: string,
): ProjectionEntry[] {
  const entries: ProjectionEntry[] = [];
  for (const facet of facets) {
    const bucket = records
      .filter((record) => record.facet === facet && isProjectionEligible(record, now))
      .sort(compareProjectionRecords)
      .slice(0, FACET_MAX_ITEMS);
    for (const record of bucket) {
      entries.push({ record, text: facetLine(facet, record) });
    }
  }
  return entries;
}

function facetLine(facet: MemoryFacet, record: MemoryRecord): string {
  const title = collapseLine(record.title, 60);
  return `- [${facet}] ${title}: ${record.content}`;
}
