import { describe, expect, it } from 'vitest';
import type { CorrectionDetail, MemoryRecord } from '../src/contracts.js';
import {
  MAX_CONTENT_CHARS,
  combineConfidence,
  decideMerge,
  evictionScore,
  evictionVictims,
  memoryKey,
  mergeCorrection,
  rejectionOf,
  similarity,
} from '../src/write.js';

function base(id = 'mem_1', overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id,
    schema: 1,
    projectId: 'proj_test',
    kind: 'decision',
    title: '本地存储选择 JSONL',
    content: '会话历史写入 JSONL 追加日志，而不是 SQLite。',
    tags: [],
    confidence: 0.8,
    key: id,
    origin: { source: 'agent', sessionId: null, runId: null, stepId: null, toolCallId: null },
    supersedes: [],
    stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
    status: 'active',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    expiresAt: null,
    ...overrides,
  };
}

describe('memory write policy', () => {
  it('rejects secrets in title or content', () => {
    expect(rejectionOf({ title: 'credential', content: 'key sk-abcdefghijklmnop1234' })).toBe('secret');
    expect(rejectionOf({ title: 'AKIA1234567890ABCDEF', content: 'a long enough body' })).toBe('secret');
    expect(rejectionOf({ title: 'token', content: 'password=hunter2hunter2' })).toBe('secret');
  });

  it('rejects oversized code blocks but allows short ones', () => {
    const shortBlock = '```ts\nconst a = 1;\n```';
    expect(rejectionOf({ title: 'snippet', content: `看这个 ${shortBlock} 的写法` })).toBeNull();
    const longBlock = `\`\`\`ts\n${'const value = 1;\n'.repeat(60)}\`\`\``;
    expect(rejectionOf({ title: 'snippet', content: longBlock })).toBe('code-block');
  });

  it('rejects over-long and too-short payloads', () => {
    expect(rejectionOf({ title: 'x', content: 'y'.repeat(MAX_CONTENT_CHARS + 1) })).toBe('too-long');
    expect(rejectionOf({ title: '   ', content: '   ' })).toBe('too-short');
    expect(rejectionOf({ title: 'a', content: 'b' })).toBe('too-short');
  });

  it('rejects too many tags', () => {
    expect(
      rejectionOf({ title: 'title', content: 'a long enough content', tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }),
    ).toBe('too-long');
  });

  it('produces a stable key per kind and normalized title', () => {
    const a = memoryKey({ kind: 'decision', title: '本地存储 选择 JSONL' });
    const b = memoryKey({ kind: 'decision', title: '  本地存储选择 jsonl ' });
    const other = memoryKey({ kind: 'risk', title: '本地存储 选择 JSONL' });
    expect(a).toBe(b);
    expect(a).not.toBe(other);
  });

  it('merges similar content and takes the longer text', () => {
    const existing = base();
    const longer = `${existing.content} 代价是查询能力弱。`;
    const decision = decideMerge(existing, { content: longer });
    expect(decision.action).toBe('merged');
    if (decision.action === 'merged') expect(decision.content).toBe(longer);
    expect(similarity(existing.content, longer)).toBeGreaterThanOrEqual(0.5);
  });

  it('replaces dissimilar content and records the superseded id', () => {
    const existing = base();
    const decision = decideMerge(existing, {
      content: '完全不同的结论：改用 SQLite，因为需要范围查询和事务。',
    });
    expect(decision.action).toBe('replaced');
    if (decision.action === 'replaced') expect(decision.supersedes).toBe(existing.id);
  });

  it('combines confidence without exceeding one', () => {
    expect(combineConfidence(0.5, 0.5)).toBeCloseTo(0.75, 5);
    expect(combineConfidence(1, 0.5)).toBe(1);
  });

  it('scores older and less used records lower for eviction', () => {
    const now = Date.parse('2026-11-02T00:00:00.000Z');
    const fresh = base('mem_fresh', { updatedAt: '2026-11-01T00:00:00.000Z' });
    const old = base('mem_old', { updatedAt: '2024-11-01T00:00:00.000Z' });
    const used = base('mem_used', {
      updatedAt: '2024-11-01T00:00:00.000Z',
      stats: { retrievals: 50, lastRetrievedAt: null, accepted: 0, rejected: 0 },
    });
    expect(evictionScore(old, now)).toBeLessThan(evictionScore(fresh, now));
    expect(evictionScore(old, now)).toBeLessThan(evictionScore(used, now));
  });
});

describe('correction merge policy', () => {
  const first = '2026-10-01T08:00:00.000Z';
  const second = '2026-10-02T08:00:00.000Z';
  const third = '2026-10-03T08:00:00.000Z';

  it('counts repeats, keeps the first occurrence and moves the last one', () => {
    const one = mergeCorrection(
      undefined,
      { severity: 'medium', enforcement: 'require', cause: 'review', remedy: '先跑 tsc' },
      first,
    );
    const two = mergeCorrection(one, { severity: 'low', enforcement: 'advise' }, second);
    const three = mergeCorrection(two, {}, third);

    expect(one.occurrences).toBe(1);
    expect(three.occurrences).toBe(3);
    expect(three.firstOccurredAt).toBe(first);
    expect(three.lastOccurredAt).toBe(third);
    expect(three.status).toBe('active');
    
    expect(three.severity).toBe('medium');
    expect(three.enforcement).toBe('require');
    expect(three.cause).toBe('review');
    expect(three.remedy).toBe('先跑 tsc');
  });

  it('escalates to the stricter severity and enforcement', () => {
    const one = mergeCorrection(undefined, { severity: 'low', enforcement: 'advise' }, first);
    const two = mergeCorrection(one, { severity: 'high', enforcement: 'block' }, second);
    const three = mergeCorrection(two, { severity: 'medium', enforcement: 'require' }, third);
    expect(three.severity).toBe('high');
    expect(three.enforcement).toBe('block');
    expect(three.occurrences).toBe(3);
  });

  it('reopens a resolved correction when it happens again', () => {
    const resolved: CorrectionDetail = {
      status: 'resolved',
      severity: 'low',
      cause: 'user',
      enforcement: 'advise',
      occurrences: 2,
      firstOccurredAt: first,
      lastOccurredAt: second,
      remedy: null,
    };
    const again = mergeCorrection(resolved, undefined, third);
    expect(again.status).toBe('active');
    expect(again.occurrences).toBe(3);
    expect(again.firstOccurredAt).toBe(first);
  });

  it('keeps the longest remedy and stays explicit when only one exists', () => {
    const one = mergeCorrection(undefined, { remedy: '先跑 tsc' }, first);
    const two = mergeCorrection(one, { remedy: '先跑 tsc 与 lint，再提交' }, second);
    const three = mergeCorrection(two, {}, third);
    expect(three.remedy).toBe('先跑 tsc 与 lint，再提交');
  });
});

describe('eviction policy', () => {
  it('never evicts a pinned record at the 1500-row ceiling', () => {
    const now = '2026-11-01T00:00:00.000Z';
    const records = Array.from({ length: 1500 }, (_, index) =>
      base(`mem_${String(index).padStart(4, '0')}`, {
        updatedAt: index === 0 ? '2020-01-01T00:00:00.000Z' : '2026-10-30T00:00:00.000Z',
        ...(index === 0 ? { pinned: true } : {}),
      }),
    );
    const victims = evictionVictims(records, now, 1200);
    expect(victims).toHaveLength(300);
    expect(victims.map((record) => record.id)).not.toContain('mem_0000');
  });

  it('still evicts the lowest scoring unpinned records first', () => {
    const now = '2026-11-01T00:00:00.000Z';
    const records = [
      base('mem_pinned', { updatedAt: '2019-01-01T00:00:00.000Z', pinned: true }),
      base('mem_old', { updatedAt: '2019-01-01T00:00:00.000Z' }),
      base('mem_mid', { updatedAt: '2024-01-01T00:00:00.000Z' }),
      base('mem_new', { updatedAt: '2026-10-31T00:00:00.000Z' }),
    ];
    const victims = evictionVictims(records, now, 2);
    expect(victims.map((record) => record.id)).toEqual(['mem_old', 'mem_mid']);
  });

  it('evicts nothing when the library is already at or below the target', () => {
    const records = [base('mem_1'), base('mem_2')];
    expect(evictionVictims(records, '2026-11-01T00:00:00.000Z', 2)).toEqual([]);
    expect(evictionVictims(records, '2026-11-01T00:00:00.000Z', 5)).toEqual([]);
  });
});
