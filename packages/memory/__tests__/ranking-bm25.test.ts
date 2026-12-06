import { describe, expect, it } from 'vitest';
import { tokenizeForIndex } from '../src/tokens.js';
import {
  BM25_K1,
  buildMemoryIndex,
  rankBm25,
} from '../src/ranking-bm25.js';
import { isMemoryVisible } from '../src/ranking.js';
import {
  EVAL_NOW,
  EVAL_PROJECT,
  MEMORY_FIXTURES,
  memoriesForProject,
} from '../__bench__/memory-fixtures.js';

const projectMemories = memoriesForProject(EVAL_PROJECT);
const index = buildMemoryIndex(projectMemories);

function rank(query: string, limit = 5) {
  return rankBm25({
    index,
    projectId: EVAL_PROJECT,
    query,
    limit,
    now: EVAL_NOW,
  }).map((hit) => hit.record.id);
}

describe('index tokenizer', () => {
  it('splits Chinese into overlapping bigrams', () => {
    expect(tokenizeForIndex('记忆机制')).toEqual(['记忆', '忆机', '机制']);
  });

  it('keeps a single CJK character as itself', () => {
    expect(tokenizeForIndex('好')).toEqual(['好']);
  });

  it('splits identifiers into overlapping trigrams so prefixes stay reachable', () => {
    expect(tokenizeForIndex('projectId')).toContain('pro');
    expect(tokenizeForIndex('projectId')).toContain('ect');
    expect(tokenizeForIndex('project')).toEqual(['pro', 'roj', 'oje', 'jec', 'ect']);
  });

  it('keeps short ASCII words whole', () => {
    expect(tokenizeForIndex('is a be')).toEqual(['is', 'a', 'be']);
  });

  it('separates mixed scripts and normalizes case and width', () => {
    expect(tokenizeForIndex('macOS 打包')).toEqual([
      'mac',
      'aco',
      'cos',
      '打包',
    ]);
    expect(tokenizeForIndex('ＪＳＯＮＬ')).toEqual(['jso', 'son', 'onl']);
  });

  it('drops punctuation runs', () => {
    expect(tokenizeForIndex('  ，。！  ')).toEqual([]);
    expect(tokenizeForIndex('')).toEqual([]);
  });
});

describe('bm25-v2 ranking', () => {
  it('recalls the memory that mentions a projectId for a project-scoped query', () => {
    expect(rank('project isolation')).toContain('mem_035');
  });

  it('answers pure Chinese queries that the baseline could not', () => {
    expect(rank('上下文压缩按什么预算来选')).toContain('mem_006');
    expect(rank('新增文件应该放在哪个目录')).toContain('mem_002');
    expect(rank('沙箱里家目录为什么不对')).toContain('mem_010');
  });

  it('keeps every candidate inside the requested project', () => {
    const mixed = buildMemoryIndex(MEMORY_FIXTURES.filter((m) => isMemoryVisible(m, EVAL_NOW)));
    const hits = rankBm25({
      index: mixed,
      projectId: EVAL_PROJECT,
      query: 'JSONL SQLite',
      now: EVAL_NOW,
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => hit.record.projectId === EVAL_PROJECT)).toBe(true);
  });

  it('hides archived and expired rows', () => {
    const found = rank('向量数据库 记忆检索 macOS ZIP', 20);
    expect(found).not.toContain('mem_e01');
    expect(found).not.toContain('mem_e02');
  });

  it('filters by kind and clamps the limit', () => {
    const kinds = rankBm25({
      index,
      projectId: EVAL_PROJECT,
      query: '中文 偏好',
      kinds: ['preference'],
      limit: 3,
      now: EVAL_NOW,
    });
    expect(kinds.every((hit) => hit.record.kind === 'preference')).toBe(true);

    
    const many = buildMemoryIndex(
      Array.from({ length: 140 }, (_, index) => ({
        ...projectMemories[0],
        id: `mem_tie_${String(index).padStart(3, '0')}`,
      })),
    );
    const query = projectMemories[0].title;
    expect(
      rankBm25({ index: many, projectId: EVAL_PROJECT, query, now: EVAL_NOW }),
    ).toHaveLength(20);
    expect(
      rankBm25({ index: many, projectId: EVAL_PROJECT, query, limit: 0, now: EVAL_NOW }),
    ).toHaveLength(1);
    expect(
      rankBm25({ index: many, projectId: EVAL_PROJECT, query, limit: 999, now: EVAL_NOW }),
    ).toHaveLength(100);
  });

  it('returns nothing for an empty query', () => {
    expect(rank('')).toEqual([]);
    expect(rank('   ，。  ')).toEqual([]);
  });

  it('applies time decay so older records score lower at equal relevance', () => {
    const base = projectMemories[0];
    const fresh = { ...base, id: 'mem_fresh', updatedAt: '2026-11-01T00:00:00.000Z' };
    const old = { ...base, id: 'mem_old', updatedAt: '2024-11-01T00:00:00.000Z' };
    const decayIndex = buildMemoryIndex([fresh, old]);
    const hits = rankBm25({
      index: decayIndex,
      projectId: EVAL_PROJECT,
      query: base.title,
      now: EVAL_NOW,
    });
    expect(hits.map((hit) => hit.record.id)).toEqual(['mem_fresh', 'mem_old']);
  });

  it('keeps k1 at the documented value', () => {
    expect(BM25_K1).toBe(1.2);
  });
});


describe('bm25 focus weighting', () => {
  it('boosts terms from the current request inside an expanded query', () => {
    const focusRecord = {
      ...projectMemories[0],
      id: 'mem_focus',
      title: '当前请求主题',
      content: '历史存储',
    };
    const historyRecord = {
      ...projectMemories[0],
      id: 'mem_history',
      title: '历史存储',
      content: '历史存储',
    };
    const focusedIndex = buildMemoryIndex([focusRecord, historyRecord]);
    const withoutFocus = rankBm25({
      index: focusedIndex,
      projectId: EVAL_PROJECT,
      query: '当前请求 历史存储',
      now: EVAL_NOW,
    });
    const withFocus = rankBm25({
      index: focusedIndex,
      projectId: EVAL_PROJECT,
      query: '当前请求 历史存储',
      focusText: '当前请求',
      now: EVAL_NOW,
    });
    const scoreOf = (hits: typeof withFocus, id: string) => hits.find((hit) => hit.record.id === id)?.score ?? 0;
    expect(scoreOf(withFocus, 'mem_focus')).toBeGreaterThan(scoreOf(withoutFocus, 'mem_focus'));
    expect(withFocus[0].record.id).toBe('mem_focus');
  });
});


describe('bm25 distilled exclusion', () => {
  it('excludes every distilled row from retrieval, even a well-formed established one', () => {
    const distilled = {
      ...projectMemories[0],
      id: 'mem_distilled',
      title: '提交前先跑定向测试',
      content: '任何改动在提交之前都要先跑相关测试。',
      origin: { ...projectMemories[0].origin, source: 'distilled' as const },
      seenIn: ['sess_a', 'sess_b'],
    };
    const healthy = {
      ...projectMemories[0],
      id: 'mem_healthy',
      title: '历史存储决策',
      content: '历史存储使用 JSONL 追加日志。',
    };
    const filtered = buildMemoryIndex([distilled, healthy]);
    expect(filtered.records.map((record) => record.id)).toEqual(['mem_healthy']);
    expect(rankBm25({
      index: filtered,
      projectId: EVAL_PROJECT,
      query: '提交 定向测试 历史存储',
      now: EVAL_NOW,
    }).map((hit) => hit.record.id)).toEqual(['mem_healthy']);
  });
});
