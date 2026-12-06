import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from '../src/contracts.js';
import { isMemoryVisible, rankSubstring, tokenizeQuery } from '../src/ranking.js';
import { legacySubstringSearch } from '../__bench__/legacy-substring-ranking.js';
import {
  EVAL_GROUPS,
  EVAL_NOW,
  EVAL_PROJECT,
  MEMORY_FIXTURES,
  MEMORY_QUERIES,
  OTHER_PROJECT,
  memoriesForProject,
} from '../__bench__/memory-fixtures.js';
import {
  INJECTION_BUDGET_TOKENS,
  measureTokens,
  percentile,
  planInjection,
  scoreOutcome,
  summarize,
  toInjectionEntries,
} from '../__bench__/memory-eval.js';
import { findUnsolvableGold, sharesTerm } from '../__bench__/solvability.js';

const projectMemories = memoriesForProject(EVAL_PROJECT);
const visibleIds = new Set(
  projectMemories.filter((memory) => isMemoryVisible(memory, EVAL_NOW)).map((memory) => memory.id),
);
const entries = toInjectionEntries(MEMORY_FIXTURES);

function rank(query: string, memories = projectMemories) {
  return rankSubstring({
    projectId: EVAL_PROJECT,
    memories,
    query,
    now: EVAL_NOW,
  });
}

const ids = (hits: ReturnType<typeof rank>) => hits.map((hit) => hit.record.id);

describe('memory ranking (substring-v1)', () => {
  it('tokenizes a whole Chinese sentence into one token (current limitation)', () => {
    expect(tokenizeQuery('上下文压缩按什么预算来选')).toEqual(['上下文压缩按什么预算来选']);
    expect(tokenizeQuery('metadata:memories')).toEqual(['metadata', 'memories']);
  });

  it('matches the frozen baseline on the golden dataset', () => {
    for (const testCase of MEMORY_QUERIES) {
      const produced = ids(rank(testCase.query));
      const frozen = legacySubstringSearch(
        EVAL_PROJECT,
        projectMemories,
        testCase.query,
        {},
        EVAL_NOW,
      ).map((hit) => hit.record.id);
      expect(produced, `${testCase.id} ${testCase.query}`).toEqual(frozen);
    }
  });

  it('rejects memories from another project where the frozen copy leaks them', () => {
    const mixed = MEMORY_FIXTURES.filter((memory) => isMemoryVisible(memory, EVAL_NOW));
    const query = 'JSONL SQLite';
    const leaked = legacySubstringSearch(OTHER_PROJECT, mixed, query, {}, EVAL_NOW);
    expect(leaked.some((hit) => hit.record.id === 'mem_x01')).toBe(true);

    const ranked = rankSubstring({
      projectId: EVAL_PROJECT,
      memories: mixed,
      query,
      now: EVAL_NOW,
    });
    expect(ranked.length).toBeGreaterThan(0);
    expect(ranked.every((hit) => hit.record.projectId === EVAL_PROJECT)).toBe(true);
    expect(ranked.some((hit) => hit.record.id === 'mem_x01')).toBe(false);
  });

  it('hides archived and expired rows', () => {
    const found = ids(rank('向量数据库 记忆检索 macOS ZIP'));
    expect(found).not.toContain('mem_e01');
    expect(found).not.toContain('mem_e02');
  });

  it('returns nothing for an empty or punctuation-only query', () => {
    expect(rank('')).toEqual([]);
    expect(rank('   ，。！  ')).toEqual([]);
  });

  it('clamps limit and keeps deterministic tie ordering', () => {
    const many: MemoryRecord[] = Array.from({ length: 140 }, (_, index) => ({
      ...projectMemories[0],
      id: `mem_tie_${String(index).padStart(3, '0')}`,
      title: 'same title',
      content: 'same content',
      confidence: 0.8,
    }));
    const defaults = rankSubstring({
      projectId: EVAL_PROJECT,
      memories: many,
      query: 'same',
      now: EVAL_NOW,
    });
    expect(defaults).toHaveLength(20);
    expect(ids(defaults)).toEqual([...ids(defaults)].sort((a, b) => a.localeCompare(b)));
    expect(
      rankSubstring({ projectId: EVAL_PROJECT, memories: many, query: 'same', limit: 0, now: EVAL_NOW }),
    ).toHaveLength(1);
    expect(
      rankSubstring({ projectId: EVAL_PROJECT, memories: many, query: 'same', limit: 999, now: EVAL_NOW }),
    ).toHaveLength(100);
  });

  it('filters by kind', () => {
    const hits = rankSubstring({
      projectId: EVAL_PROJECT,
      memories: projectMemories,
      query: '中文',
      kinds: ['preference'],
      now: EVAL_NOW,
    });
    expect(ids(hits)).toEqual(['mem_003']);
  });
});

describe('retrieval dataset', () => {
  it('has unique ids and existing gold references', () => {
    const memoryIds = new Set(MEMORY_FIXTURES.map((memory) => memory.id));
    expect(memoryIds.size).toBe(MEMORY_FIXTURES.length);
    const queryIds = new Set(MEMORY_QUERIES.map((testCase) => testCase.id));
    expect(queryIds.size).toBe(MEMORY_QUERIES.length);
    for (const testCase of MEMORY_QUERIES) {
      expect(testCase.gold.length, testCase.id).toBeGreaterThan(0);
      for (const id of testCase.gold) expect(memoryIds.has(id), `${testCase.id} -> ${id}`).toBe(true);
      expect(visibleIds.has(testCase.gold[0]), `${testCase.id} gold must be visible`).toBe(true);
    }
  });

  it('covers every group', () => {
    for (const group of EVAL_GROUPS) {
      expect(MEMORY_QUERIES.some((testCase) => testCase.group === group), group).toBe(true);
    }
  });

  it('gives every required group a lexical overlap with its gold', () => {
    expect(findUnsolvableGold(MEMORY_QUERIES, projectMemories)).toEqual([]);
  });

  it('keeps substring identifier matching so `project` still reaches `projectId`', () => {
    const memory = projectMemories.find((candidate) => candidate.id === 'mem_035');
    expect(memory).toBeDefined();
    expect(sharesTerm('project isolation', memory!)).toBe(true);
    expect(sharesTerm('历史', projectMemories.find((candidate) => candidate.id === 'mem_001')!)).toBe(true);
  });
});

describe('retrieval metrics', () => {
  it('scores recall, MRR and hit@1 from rank positions', () => {
    const record = projectMemories[0];
    const testCase = { id: 'unit', query: 'x', group: 'en' as const, gold: ['a', 'b'] };
    const outcome = scoreOutcome({
      testCase,
      ranked: [
        { record: { ...record, id: 'z' }, score: 3 },
        { record: { ...record, id: 'a' }, score: 2 },
      ],
      entries: new Map(),
      projectId: EVAL_PROJECT,
      visibleIds: new Set(['a', 'b']),
      latencyMs: 1,
    });
    expect(outcome.recall).toBe(0.5);
    expect(outcome.mrr).toBe(0.5);
    expect(outcome.hitAt1).toBe(false);
    expect(outcome.missing).toEqual(['b']);
  });

  it('flags out-of-scope results as violations', () => {
    const record = projectMemories[0];
    const report = summarize(
      'unit',
      'test',
      [
        scoreOutcome({
          testCase: { id: 'u', query: 'x', group: 'en', gold: ['a'] },
          ranked: [{ record: { ...record, id: 'a', projectId: OTHER_PROJECT }, score: 1 }],
          entries: new Map(),
          projectId: EVAL_PROJECT,
          visibleIds: new Set(['a']),
          latencyMs: 1,
        }),
      ],
      EVAL_GROUPS,
    );
    expect(report.violations.length).toBe(1);
    expect(report.violations[0]).toContain('out-of-scope');
  });

  it('never exceeds the injection token budget', () => {
    const ranked = MEMORY_QUERIES.flatMap((testCase) => rank(testCase.query)).slice(0, 40);
    const plan = planInjection(ranked, entries);
    expect(plan.tokens).toBeLessThanOrEqual(INJECTION_BUDGET_TOKENS);
    expect(plan.ids.length).toBeLessThanOrEqual(ranked.length);
  });

  it('measures tokens with the injected counter', () => {
    expect(measureTokens('')).toBe(0);
    expect(measureTokens('中文四个字')).toBeGreaterThan(0);
  });

  it('computes percentiles on small samples', () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4], 95)).toBe(4);
  });
});
