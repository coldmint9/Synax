import type {
  ContextSection,
  CorrectionDetail,
  CorrectionEnforcement,
  CorrectionSeverity,
  GuardSpec,
  MemoryRecord,
} from './contracts.js';
import type { TokenCounter } from './ports.js';
import { systemClock } from './ports.js';
import {
  PROJECTION_ITEM_CHARS,
  collapseLine,
  renderSection,
} from './projection.js';
import type { ProjectionEntry, ProjectionInput } from './projection.js';
import { isMemoryVisible } from './ranking.js';
import { memoryScopeOf } from './scope.js';











export const MEMORY_GUARDS_SECTION_ID = 'memory-guards' as const;
export const MEMORY_GUARDS_LABEL = '记忆守卫';
export const MEMORY_GUARDS_BUDGET_TOKENS = 120;
export const GUARD_STATEMENT_CHARS = 100;

const SEVERITY_RANK: Record<CorrectionSeverity, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

const ENFORCEMENT_RANK: Record<CorrectionEnforcement, number> = {
  advise: 0,
  require: 1,
  block: 2,
};

export interface GuardsProjectionInput {
  records: readonly MemoryRecord[];
  projectId: string;
  
  subjectId?: string;
  budgetTokens?: number;
  
  now?: string;
  counter?: TokenCounter;
  itemChars?: number;
  
  heading?: boolean;
}


export type CorrectionRecord = MemoryRecord & { correction: CorrectionDetail };


export function isActiveCorrection(record: MemoryRecord): record is CorrectionRecord {
  return (
    record.kind === 'correction' &&
    record.correction !== undefined &&
    record.correction.status === 'active' &&
    record.status === 'active'
  );
}


export function guardSpecs(input: GuardsProjectionInput): GuardSpec[] {
  return orderedCorrections(input).map(toGuardSpec);
}






function standsInPrompt(record: CorrectionRecord): boolean {
  return record.correction.enforcement !== 'advise' || record.correction.occurrences > 1;
}

export function projectGuards(input: GuardsProjectionInput): ContextSection | null {
  const corrections = orderedCorrections(input).filter(standsInPrompt);
  if (!corrections.length) return null;
  const entries: ProjectionEntry[] = corrections.map((record) => ({
    record,
    text: guardLine(record),
  }));
  const projection: ProjectionInput = {
    records: input.records,
    budgetTokens: input.budgetTokens ?? MEMORY_GUARDS_BUDGET_TOKENS,
    now: input.now ?? systemClock.now(),
    itemChars: input.itemChars ?? PROJECTION_ITEM_CHARS,
    heading: input.heading !== false,
    ...(input.counter ? { counter: input.counter } : {}),
  };
  return renderSection(MEMORY_GUARDS_SECTION_ID, MEMORY_GUARDS_LABEL, entries, projection);
}

function orderedCorrections(input: GuardsProjectionInput): CorrectionRecord[] {
  const now = input.now ?? systemClock.now();
  return input.records
    .filter(isActiveCorrection)
    .filter((record) => isMemoryVisible(record, now))
    .filter((record) => inGuardOwner(record, input.projectId, input.subjectId))
    .sort(compareGuards);
}

function inGuardOwner(
  record: MemoryRecord,
  projectId: string,
  subjectId: string | undefined,
): boolean {
  if (memoryScopeOf(record) === 'user') {
    return Boolean(subjectId) && record.subjectId === subjectId;
  }
  return record.projectId === projectId;
}

function compareGuards(a: CorrectionRecord, b: CorrectionRecord): number {
  const severity =
    SEVERITY_RANK[b.correction.severity] - SEVERITY_RANK[a.correction.severity];
  if (severity) return severity;
  const enforcement =
    ENFORCEMENT_RANK[b.correction.enforcement] -
    ENFORCEMENT_RANK[a.correction.enforcement];
  if (enforcement) return enforcement;
  if (a.correction.occurrences !== b.correction.occurrences) {
    return b.correction.occurrences - a.correction.occurrences;
  }
  if (a.correction.lastOccurredAt !== b.correction.lastOccurredAt) {
    return b.correction.lastOccurredAt.localeCompare(a.correction.lastOccurredAt);
  }
  return a.id.localeCompare(b.id);
}

function statementOf(record: CorrectionRecord): string {
  const lesson = record.correction.lesson?.trim();
  const remedy = record.correction.remedy?.trim();
  const source = lesson && lesson.length ? lesson : remedy && remedy.length ? remedy : record.content;
  return collapseLine(source, GUARD_STATEMENT_CHARS);
}

function toGuardSpec(record: CorrectionRecord): GuardSpec {
  return {
    id: record.id,
    statement: statementOf(record),
    severity: record.correction.severity,
    enforcement: record.correction.enforcement,
    occurrences: record.correction.occurrences,
    lastOccurredAt: record.correction.lastOccurredAt,
    ...(record.correction.guardRules?.length
      ? { rules: record.correction.guardRules }
      : {}),
  };
}

function guardLine(record: CorrectionRecord): string {
  const { severity, enforcement, occurrences } = record.correction;
  const repeat = occurrences > 1 ? ` x${occurrences}` : '';
  return `- [${severity}/${enforcement}${repeat}] ${statementOf(record)}`;
}
