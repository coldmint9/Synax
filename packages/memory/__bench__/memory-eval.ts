import type { ContextSection, ContextSectionId, MemoryHit, MemoryRecord } from '../src/contracts.js';
import { projectGuards } from '../src/guards.js';
import { approximateTokens } from '../src/ports.js';
import type { TokenCounter } from '../src/ports.js';
import { projectProjectBrief, projectUserProfile } from '../src/profile.js';
import {
  MEMORY_STANDING_BUDGET_TOKENS,
  PROJECT_MEMORY_LABEL,
  PROJECT_MEMORY_SECTION_ID,
} from '../src/service.js';
import type { EvalGroup, MemoryQueryCase } from './memory-fixtures.js';















let tokenCounter: TokenCounter = approximateTokens;


export function configureTokenCounter(counter: TokenCounter): void {
  tokenCounter = counter;
}

export function measureTokens(text: string): number {
  return tokenCounter(text);
}

export const EVAL_K = 5;
export const INJECTION_BUDGET_TOKENS = 600;
export const INJECTION_ITEM_CHARS = 800;

export interface InjectionEntry {
  id: string;
  title: string;
  kind: string;
  content: string;
}

export interface InjectionPlan {
  ids: string[];
  tokens: number;
  truncated: string[];
  skipped: number;
}

export interface QueryOutcome {
  id: string;
  group: EvalGroup;
  query: string;
  gold: string[];
  retrieved: string[];
  recall: number;
  precision: number;
  mrr: number;
  hitAt1: boolean;
  injectionIds: string[];
  injectionRecall: number;
  injectionTokens: number;
  latencyMs: number;
  missing: string[];
  leaked: string[];
}

export interface GroupSummary {
  group: EvalGroup;
  cases: number;
  recallAtK: number;
  hitAt1: number;
  mrrAtK: number;
  injectionRecall: number;
  
  injectionTokensP50: number;
  injectionTokensP95: number;
  
  budgetShare: number;
  
  tokenShare: number;
  p50Ms: number;
  p95Ms: number;
}

export interface EvalReport {
  label: string;
  algorithm: string;
  k: number;
  budgetTokens: number;
  cases: number;
  summary: GroupSummary;
  byGroup: GroupSummary[];
  outcomes: QueryOutcome[];
  violations: string[];
}

export function toInjectionEntries(
  memories: readonly MemoryRecord[],
): Map<string, InjectionEntry> {
  return new Map(
    memories.map((memory) => [
      memory.id,
      {
        id: memory.id,
        title: memory.title,
        kind: memory.kind,
        content: memory.content,
      },
    ]),
  );
}



export function injectionLine(
  entry: InjectionEntry,
  chars = INJECTION_ITEM_CHARS,
): { line: string; truncated: boolean } {
  const content = entry.content.slice(0, chars);
  return {
    line: JSON.stringify({
      id: entry.id,
      title: entry.title,
      type: entry.kind,
      content,
      truncated: entry.content.length > chars,
    }),
    truncated: entry.content.length > chars,
  };
}

export function planInjection(
  ranked: readonly MemoryHit[],
  entries: ReadonlyMap<string, InjectionEntry>,
  budgetTokens = INJECTION_BUDGET_TOKENS,
): InjectionPlan {
  const ids: string[] = [];
  const truncated: string[] = [];
  let tokens = 0;
  for (const hit of ranked) {
    
    if (hit.record.kind === 'correction') continue;
    const entry = entries.get(hit.record.id);
    if (!entry) continue;
    const { line, truncated: isTruncated } = injectionLine(entry);
    const cost = measureTokens(line);
    if (tokens + cost > budgetTokens) break;
    ids.push(hit.record.id);
    tokens += cost;
    if (isTruncated) truncated.push(hit.record.id);
  }
  return { ids, tokens, truncated, skipped: ranked.length - ids.length };
}

function ratio(hits: number, total: number): number {
  return total === 0 ? 0 : hits / total;
}

export function scoreOutcome(input: {
  testCase: MemoryQueryCase;
  ranked: readonly MemoryHit[];
  entries: ReadonlyMap<string, InjectionEntry>;
  projectId: string;
  visibleIds: ReadonlySet<string>;
  k?: number;
  budgetTokens?: number;
  latencyMs: number;
}): QueryOutcome {
  const { testCase, ranked, entries, projectId, visibleIds } = input;
  const k = input.k ?? EVAL_K;
  const retrieved = ranked.map((hit) => hit.record.id);
  const topK = retrieved.slice(0, k);
  const gold = new Set(testCase.gold);
  const topKHits = topK.filter((id) => gold.has(id));
  const firstGoldIndex = topK.findIndex((id) => gold.has(id));
  const plan = planInjection(ranked, entries, input.budgetTokens);
  const injectionHits = plan.ids.filter((id) => gold.has(id));

  const leaked = ranked
    .filter((hit) => hit.record.projectId !== projectId || !visibleIds.has(hit.record.id))
    .map((hit) => hit.record.id);

  return {
    id: testCase.id,
    group: testCase.group,
    query: testCase.query,
    gold: [...testCase.gold],
    retrieved,
    recall: ratio(topKHits.length, gold.size),
    precision: ratio(topKHits.length, k),
    mrr: firstGoldIndex >= 0 ? 1 / (firstGoldIndex + 1) : 0,
    hitAt1: retrieved.length > 0 && gold.has(retrieved[0]),
    injectionIds: plan.ids,
    injectionRecall: ratio(injectionHits.length, gold.size),
    injectionTokens: plan.tokens,
    latencyMs: input.latencyMs,
    missing: [...gold].filter((id) => !topK.includes(id)),
    leaked: [...new Set(leaked)],
  };
}

export function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index];
}

function aggregate(
  group: EvalGroup,
  rows: readonly QueryOutcome[],
  budgetTokens: number,
  allInjectedTokens: number,
): GroupSummary {
  const latencies = rows.map((row) => row.latencyMs);
  const tokens = rows.map((row) => row.injectionTokens);
  const groupTokens = tokens.reduce((sum, value) => sum + value, 0);
  const tokensP50 = percentile(tokens, 50);
  return {
    group,
    cases: rows.length,
    recallAtK: ratio(rows.reduce((sum, row) => sum + row.recall, 0), rows.length),
    hitAt1: ratio(rows.filter((row) => row.hitAt1).length, rows.length),
    mrrAtK: ratio(rows.reduce((sum, row) => sum + row.mrr, 0), rows.length),
    injectionRecall: ratio(
      rows.reduce((sum, row) => sum + row.injectionRecall, 0),
      rows.length,
    ),
    injectionTokensP50: tokensP50,
    injectionTokensP95: percentile(tokens, 95),
    budgetShare: budgetTokens > 0 ? tokensP50 / budgetTokens : 0,
    tokenShare: allInjectedTokens > 0 ? groupTokens / allInjectedTokens : 0,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
  };
}

export function summarizeGroup(
  group: EvalGroup,
  outcomes: readonly QueryOutcome[],
  options: { budgetTokens?: number; allTokens?: number } = {},
): GroupSummary {
  const rows = outcomes.filter((outcome) => outcome.group === group);
  return aggregate(
    group,
    rows,
    options.budgetTokens ?? INJECTION_BUDGET_TOKENS,
    options.allTokens ?? rows.reduce((sum, row) => sum + row.injectionTokens, 0),
  );
}

export function summarize(
  label: string,
  algorithm: string,
  outcomes: readonly QueryOutcome[],
  groupOrder: readonly EvalGroup[],
  options: { k?: number; budgetTokens?: number } = {},
): EvalReport {
  const violations: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.leaked.length) {
      violations.push(
        `${outcome.id} returned out-of-scope ids: ${outcome.leaked.join(', ')}`,
      );
    }
    if (outcome.injectionTokens > (options.budgetTokens ?? INJECTION_BUDGET_TOKENS)) {
      violations.push(
        `${outcome.id} injected ${outcome.injectionTokens} tokens over budget`,
      );
    }
  }
  const budgetTokens = options.budgetTokens ?? INJECTION_BUDGET_TOKENS;
  const allTokens = outcomes.reduce((sum, row) => sum + row.injectionTokens, 0);
  const byGroup = groupOrder.map((group) =>
    summarizeGroup(group, outcomes, { budgetTokens, allTokens }),
  );
  const overall: GroupSummary = aggregate('zh-natural', outcomes, budgetTokens, allTokens);
  return {
    label,
    algorithm,
    k: options.k ?? EVAL_K,
    budgetTokens,
    cases: outcomes.length,
    summary: overall,
    byGroup,
    outcomes: outcomes.map((outcome) => ({ ...outcome })),
    violations,
  };
}

const GROUP_LABEL: Record<EvalGroup, string> = {
  'zh-natural': 'zh-natural',
  'zh-with-identifier': 'zh+identifier',
  identifier: 'identifier',
  en: 'en',
  mixed: 'mixed',
  'user-profile': 'user-profile',
  'project-brief': 'project-brief',
  correction: 'correction',
  'cross-lingual': 'cross-lingual',
  semantic: 'semantic',
};

export function groupLabel(group: EvalGroup): string {
  return GROUP_LABEL[group];
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}








export function formatReport(report: EvalReport): string {
  const header =
    '| group | cases | recall@k | hit@1 | mrr@k | inject-recall | tok p50 | tok p95 | budget@P50 | tok share | p50 | p95 |';
  const divider =
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |';
  const row = (label: string, summary: GroupSummary): string =>
    `| ${label} | ${summary.cases} | ${pct(summary.recallAtK)} | ${pct(
      summary.hitAt1,
    )} | ${summary.mrrAtK.toFixed(3)} | ${pct(summary.injectionRecall)} | ${
      summary.injectionTokensP50
    } | ${summary.injectionTokensP95} | ${pct(summary.budgetShare)} | ${pct(
      summary.tokenShare,
    )} | ${summary.p50Ms.toFixed(2)} ms | ${summary.p95Ms.toFixed(2)} ms |`;
  const rows = report.byGroup.map((summary) => row(GROUP_LABEL[summary.group], summary));
  return [header, divider, ...rows, row('**all**', report.summary)].join('\n');
}

export function formatMisses(report: EvalReport, limit = 40): string {
  return report.outcomes
    .filter((outcome) => outcome.recall < 1)
    .slice(0, limit)
    .map(
      (outcome) =>
        `- ${outcome.id} [${GROUP_LABEL[outcome.group]}] "${outcome.query}" missing ${outcome.missing.join(
          ', ',
        )} | got ${outcome.retrieved.slice(0, 3).join(', ') || '(none)'}`,
    )
    .join('\n');
}



export const GROUP_BLOCK: Record<EvalGroup, ContextSectionId> = {
  'zh-natural': PROJECT_MEMORY_SECTION_ID,
  'zh-with-identifier': PROJECT_MEMORY_SECTION_ID,
  identifier: PROJECT_MEMORY_SECTION_ID,
  en: PROJECT_MEMORY_SECTION_ID,
  mixed: PROJECT_MEMORY_SECTION_ID,
  'cross-lingual': PROJECT_MEMORY_SECTION_ID,
  semantic: PROJECT_MEMORY_SECTION_ID,
  'user-profile': 'user-profile',
  'project-brief': 'project-brief',
  correction: 'memory-guards',
};

export interface BlockPlanEntry {
  id: ContextSectionId;
  label: string;
  tokens: number;
  ids: string[];
}

export interface BlockPlan {
  blocks: BlockPlanEntry[];
  ids: string[];
  tokens: number;
}

function toBlockPlan(sections: readonly ContextSection[]): BlockPlan {
  return {
    blocks: sections.map((section) => ({
      id: section.id,
      label: section.label,
      tokens: section.tokens,
      ids: [...section.ids],
    })),
    ids: [...new Set(sections.flatMap((section) => section.ids))],
    tokens: sections.reduce((sum, section) => sum + section.tokens, 0),
  };
}








export function planStandingBlocks(input: {
  records: readonly MemoryRecord[];
  projectId: string;
  subjectId?: string;
  now: string;
  counter?: TokenCounter;
}): BlockPlan {
  const shared = {
    records: input.records,
    now: input.now,
    ...(input.counter ? { counter: input.counter } : {}),
  };
  const sections: ContextSection[] = [];
  if (input.subjectId) {
    const profile = projectUserProfile({ ...shared, subjectId: input.subjectId });
    if (profile) sections.push(profile);
  }
  const brief = projectProjectBrief({ ...shared, projectId: input.projectId });
  if (brief) sections.push(brief);
  const guards = projectGuards({
    ...shared,
    projectId: input.projectId,
    ...(input.subjectId ? { subjectId: input.subjectId } : {}),
  });
  if (guards) sections.push(guards);
  return toBlockPlan(sections);
}


export function planTopicBlock(
  ranked: readonly MemoryHit[],
  entries: ReadonlyMap<string, InjectionEntry>,
  budgetTokens = INJECTION_BUDGET_TOKENS,
): BlockPlanEntry | null {
  const plan = planInjection(ranked, entries, budgetTokens);
  if (!plan.ids.length) return null;
  return {
    id: PROJECT_MEMORY_SECTION_ID,
    label: PROJECT_MEMORY_LABEL,
    tokens: plan.tokens,
    ids: plan.ids,
  };
}

export interface BlockOutcome {
  id: string;
  group: EvalGroup;
  query: string;
  gold: string[];
  targetBlockId: ContextSectionId;
  blockIds: ContextSectionId[];
  
  hit: boolean;
  
  targetTokens: number;
  
  tokens: number;
  budgetShare: number;
}

export function scoreBlockOutcome(input: {
  testCase: MemoryQueryCase;
  standing: BlockPlan;
  topic: BlockPlanEntry | null;
  budgetTokens?: number;
}): BlockOutcome {
  const budget = (input.budgetTokens ?? INJECTION_BUDGET_TOKENS) + MEMORY_STANDING_BUDGET_TOKENS;
  const blocks = input.topic
    ? [...input.standing.blocks, input.topic]
    : input.standing.blocks;
  const target = GROUP_BLOCK[input.testCase.group];
  const targetBlock = blocks.find((block) => block.id === target);
  return {
    id: input.testCase.id,
    group: input.testCase.group,
    query: input.testCase.query,
    gold: [...input.testCase.gold],
    targetBlockId: target,
    blockIds: blocks.map((block) => block.id),
    hit: Boolean(targetBlock?.ids.some((id) => input.testCase.gold.includes(id))),
    targetTokens: targetBlock?.tokens ?? 0,
    tokens: blocks.reduce((sum, block) => sum + block.tokens, 0),
    budgetShare: budget > 0 ? blocks.reduce((sum, block) => sum + block.tokens, 0) / budget : 0,
  };
}

export interface BlockGroupSummary {
  group: EvalGroup;
  blockId: ContextSectionId;
  cases: number;
  hitRate: number;
  targetTokens: number;
  tokenShare: number;
  tokensP50: number;
  tokensP95: number;
  budgetShareP50: number;
}

export interface BlockReport {
  
  budgetTokens: number;
  
  capTokens: number;
  cases: number;
  hitRate: number;
  tokensP50: number;
  tokensP95: number;
  budgetShareP50: number;
  standing: BlockPlan;
  byGroup: BlockGroupSummary[];
}


export function summarizeBlocks(
  standing: BlockPlan,
  outcomes: readonly BlockOutcome[],
  groupOrder: readonly EvalGroup[],
  budgetTokens = INJECTION_BUDGET_TOKENS,
): BlockReport {
  const tokens = outcomes.map((outcome) => outcome.tokens);
  const tokensP50 = percentile(tokens, 50);
  const capTokens = budgetTokens + MEMORY_STANDING_BUDGET_TOKENS;
  const byGroup = groupOrder.map((group): BlockGroupSummary => {
    const rows = outcomes.filter((outcome) => outcome.group === group);
    const targetTokens = percentile(rows.map((row) => row.targetTokens), 50);
    const groupTokens = rows.map((row) => row.tokens);
    return {
      group,
      blockId: GROUP_BLOCK[group],
      cases: rows.length,
      hitRate: ratio(rows.filter((row) => row.hit).length, rows.length),
      targetTokens,
      tokenShare: tokensP50 > 0 ? targetTokens / tokensP50 : 0,
      tokensP50: percentile(groupTokens, 50),
      tokensP95: percentile(groupTokens, 95),
      budgetShareP50: capTokens > 0 ? percentile(groupTokens, 50) / capTokens : 0,
    };
  });
  return {
    budgetTokens,
    capTokens,
    cases: outcomes.length,
    hitRate: ratio(outcomes.filter((outcome) => outcome.hit).length, outcomes.length),
    tokensP50,
    tokensP95: percentile(tokens, 95),
    budgetShareP50: capTokens > 0 ? tokensP50 / capTokens : 0,
    standing,
    byGroup,
  };
}

export function formatStandingBlocks(report: BlockReport): string {
  const rows = report.standing.blocks.map(
    (block) =>
      `| ${block.id} | ${block.label} | ${block.tokens} | ${block.ids.length} | ${block.ids.join(', ') || '(empty)'} |`,
  );
  const header = '| block | label | tokens | items | item ids |';
  const divider = '| --- | --- | ---: | ---: | --- |';
  return [
    header,
    divider,
    ...(rows.length ? rows : ['| (none) | - | 0 | 0 | - |']),
    `| **standing total** | | **${report.standing.tokens}** | ${report.standing.ids.length} | ${pct(
      MEMORY_STANDING_BUDGET_TOKENS > 0
        ? report.standing.tokens / MEMORY_STANDING_BUDGET_TOKENS
        : 0,
    )} of ${MEMORY_STANDING_BUDGET_TOKENS} tok |`,
  ].join('\n');
}


export function formatBlockReport(report: BlockReport): string {
  const header =
    '| group | block | cases | block-hit | block tok | block share | tok p50 | tok p95 | budget@P50 |';
  const divider = '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |';
  const row = (summary: BlockGroupSummary): string =>
    `| ${GROUP_LABEL[summary.group]} | ${summary.blockId} | ${summary.cases} | ${pct(
      summary.hitRate,
    )} | ${summary.targetTokens} | ${pct(summary.tokenShare)} | ${summary.tokensP50} | ${
      summary.tokensP95
    } | ${pct(summary.budgetShareP50)} |`;
  return [
    header,
    divider,
    ...report.byGroup.map(row),
    `| **all** | - | ${report.cases} | ${pct(report.hitRate)} | - | - | ${report.tokensP50} | ${
      report.tokensP95
    } | ${pct(report.budgetShareP50)} |`,
  ].join('\n');
}
