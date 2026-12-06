import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from '../src/contracts.js';
import { isMemoryRetrievalEligible } from '../src/quality.js';

function record(source: MemoryRecord['origin']['source'], overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    schema: 1,
    id: `mem_${source}`,
    projectId: 'proj_test',
    kind: 'convention',
    title: '提交前先跑定向测试',
    content: '任何改动在提交之前都要先跑相关测试。',
    tags: [],
    confidence: 0.9,
    key: `key_${source}`,
    origin: { source, sessionId: 'sess_a', runId: null, stepId: null, toolCallId: null },
    supersedes: [],
    stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
    status: 'active',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    expiresAt: null,
    seenIn: ['sess_a', 'sess_b'],
    ...overrides,
  };
}

describe('isMemoryRetrievalEligible', () => {
  it('rejects every distilled row, including a well-formed established one', () => {
    expect(isMemoryRetrievalEligible(record('distilled'))).toBe(false);
  });

  it('keeps explicit user and agent writes eligible', () => {
    expect(isMemoryRetrievalEligible(record('user'))).toBe(true);
    expect(isMemoryRetrievalEligible(record('agent'))).toBe(true);
  });
});
