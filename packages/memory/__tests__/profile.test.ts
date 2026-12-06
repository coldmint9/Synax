import { describe, expect, it } from 'vitest';
import type { CorrectionDetail, MemoryRecord } from '../src/contracts.js';
import {
  FACET_MAX_ITEMS,
  PROJECT_BRIEF_BUDGET_TOKENS,
  projectProjectBrief,
  projectUserProfile,
} from '../src/profile.js';
import {
  GUARD_STATEMENT_CHARS,
  MEMORY_GUARDS_BUDGET_TOKENS,
  guardSpecs,
  projectGuards,
} from '../src/guards.js';

const NOW = '2026-11-01T00:00:00.000Z';

function record(id: string, overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id,
    schema: 1,
    projectId: 'proj_test',
    kind: 'preference',
    title: `标题 ${id}`,
    content: `内容 ${id}`,
    tags: [],
    confidence: 0.9,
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

function userRecord(id: string, overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return record(id, { scope: 'user', subjectId: 'user_1', ...overrides });
}

function detail(overrides: Partial<CorrectionDetail> = {}): CorrectionDetail {
  return {
    status: 'active',
    severity: 'low',
    cause: 'review',
    enforcement: 'advise',
    occurrences: 1,
    firstOccurredAt: '2026-09-01T00:00:00.000Z',
    lastOccurredAt: '2026-09-01T00:00:00.000Z',
    remedy: null,
    ...overrides,
  };
}

function correctionRecord(id: string, overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return record(id, {
    kind: 'correction',
    title: `纠正 ${id}`,
    content: `纠正内容 ${id}`,
    correction: detail(),
    ...overrides,
  });
}

function facetOf(line: string): string {
  return line.slice(3, line.indexOf(']'));
}

describe('user profile projection', () => {
  it('renders facets in the fixed taxonomy order', () => {
    const records = [
      userRecord('mem_work', { facet: 'workflow' }),
      userRecord('mem_pref_4', { facet: 'preference', confidence: 0.71 }),
      userRecord('mem_ident', { facet: 'identity' }),
      userRecord('mem_pref_1', { facet: 'preference', confidence: 0.95 }),
      userRecord('mem_pref_2', { facet: 'preference', confidence: 0.9 }),
      userRecord('mem_pref_3', { facet: 'preference', confidence: 0.8 }),
      userRecord('mem_exp', { facet: 'expertise' }),
      userRecord('mem_other_subject', { facet: 'identity', subjectId: 'user_2' }),
    ];
    const section = projectUserProfile({ records, subjectId: 'user_1', now: NOW, budgetTokens: 5000 });
    expect(section).not.toBeNull();
    const lines = section!.content.split('\n').filter((line) => line.startsWith('- ['));
    expect(lines.map(facetOf)).toEqual([
      'identity',
      'preference',
      'preference',
      'preference',
      'expertise',
      'workflow',
    ]);
    expect(section!.ids).toEqual([
      'mem_ident',
      'mem_pref_1',
      'mem_pref_2',
      'mem_pref_3',
      'mem_exp',
      'mem_work',
    ]);
    
    expect(section!.ids).not.toContain('mem_pref_4');
    expect(section!.ids).not.toContain('mem_other_subject');
  });

  it(`caps each facet at ${FACET_MAX_ITEMS} rows`, () => {
    const records = Array.from({ length: 6 }, (_, index) =>
      userRecord(`mem_pref_${index}`, { facet: 'preference', confidence: 0.9 - index * 0.01 }),
    );
    const section = projectUserProfile({ records, subjectId: 'user_1', now: NOW, budgetTokens: 5000 });
    expect(section!.ids).toHaveLength(FACET_MAX_ITEMS);
  });

  it('gates low confidence but always keeps pinned rows', () => {
    const records = [
      userRecord('mem_low', { facet: 'preference', confidence: 0.69 }),
      userRecord('mem_pinned', { facet: 'identity', confidence: 0.2, pinned: true }),
    ];
    const section = projectUserProfile({ records, subjectId: 'user_1', now: NOW });
    expect(section!.ids).toEqual(['mem_pinned']);
  });

  it('is byte stable regardless of record order', () => {
    const records = [
      userRecord('mem_b', { facet: 'preference', confidence: 0.9 }),
      userRecord('mem_a', { facet: 'preference', confidence: 0.9 }),
      userRecord('mem_c', { facet: 'identity', confidence: 0.8 }),
    ];
    const forward = projectUserProfile({ records, subjectId: 'user_1', now: NOW })!;
    const reversed = projectUserProfile({
      records: [...records].reverse(),
      subjectId: 'user_1',
      now: NOW,
    })!;
    expect(reversed.content).toBe(forward.content);
    expect(reversed.ids).toEqual(forward.ids);
  });

  it('stays inside its own budget and drops the tail', () => {
    const long = '这是一条很长的偏好说明，用来把画像预算占满并触发截断处理。'.repeat(2);
    const records = [
      ...Array.from({ length: 3 }, (_, index) =>
        userRecord(`mem_identity_${index}`, { facet: 'identity', content: long }),
      ),
      ...Array.from({ length: 3 }, (_, index) =>
        userRecord(`mem_preference_${index}`, { facet: 'preference', content: long }),
      ),
      ...Array.from({ length: 3 }, (_, index) =>
        userRecord(`mem_expertise_${index}`, { facet: 'expertise', content: long }),
      ),
      ...Array.from({ length: 3 }, (_, index) =>
        userRecord(`mem_workflow_${index}`, { facet: 'workflow', content: long }),
      ),
    ];
    const section = projectUserProfile({ records, subjectId: 'user_1', now: NOW });
    expect(section!.tokens).toBeLessThanOrEqual(300);
    expect(section!.ids.length).toBeGreaterThan(0);
    expect(section!.ids.length).toBeLessThan(records.length);
    expect(section!.content.startsWith('用户画像\n')).toBe(true);
  });

  it('returns nothing without a subject or without user rows', () => {
    expect(projectUserProfile({ records: [userRecord('mem_1')], now: NOW })).toBeNull();
    expect(
      projectUserProfile({ records: [record('mem_1', { facet: 'identity' })], subjectId: 'user_1', now: NOW }),
    ).toBeNull();
  });
});

describe('project brief projection', () => {
  it('uses project rows and brief facets only', () => {
    const records = [
      record('mem_risk', { facet: 'risk' }),
      record('mem_decision', { facet: 'decision' }),
      record('mem_convention', { facet: 'convention' }),
      record('mem_user_pref', { scope: 'user', subjectId: 'user_1', facet: 'preference' }),
      record('mem_other_project', { projectId: 'proj_other', facet: 'decision' }),
    ];
    const section = projectProjectBrief({ records, projectId: 'proj_test', now: NOW });
    expect(section!.id).toBe('project-brief');
    expect(section!.ids).toEqual(['mem_decision', 'mem_convention', 'mem_risk']);
    expect(section!.content.startsWith('项目简报\n')).toBe(true);
  });

  it('stays inside its own budget', () => {
    const long = '这个项目在历史上多次因为同类问题返工，需要提前规避同类风险。'.repeat(2);
    const records = Array.from({ length: 12 }, (_, index) =>
      record(`mem_${index}`, {
        facet: index % 2 === 0 ? 'decision' : 'risk',
        content: long,
      }),
    );
    const section = projectProjectBrief({ records, projectId: 'proj_test', now: NOW });
    expect(section!.tokens).toBeLessThanOrEqual(PROJECT_BRIEF_BUDGET_TOKENS);
    expect(section!.ids.length).toBeGreaterThan(0);
    expect(section!.ids.length).toBeLessThan(records.length);
  });
});

describe('guard projection', () => {
  it('orders by severity, enforcement, repeats and recency', () => {
    const records = [
      correctionRecord('mem_low', { correction: detail() }),
      correctionRecord('mem_high', {
        correction: detail({ severity: 'high', enforcement: 'require', occurrences: 2 }),
      }),
      correctionRecord('mem_medium', {
        correction: detail({ severity: 'medium', enforcement: 'block' }),
      }),
    ];
    expect(guardSpecs({ records, projectId: 'proj_test', now: NOW }).map((guard) => guard.id)).toEqual([
      'mem_high',
      'mem_medium',
      'mem_low',
    ]);
  });

  it('renders severity, enforcement and repeat count on one line', () => {
    const records = [
      correctionRecord('mem_tsc', {
        correction: detail({ severity: 'high', enforcement: 'require', occurrences: 3, remedy: '先跑 tsc' }),
      }),
    ];
    const section = projectGuards({ records, projectId: 'proj_test', now: NOW });
    expect(section!.content).toBe('记忆守卫\n- [high/require x3] 先跑 tsc');
  });

  it('keeps a first advisory report out of the prompt but not out of enforcement', () => {
    const once = [correctionRecord('mem_once', { correction: detail({ remedy: '改坏后先报告' }) })];
    
    expect(projectGuards({ records: once, projectId: 'proj_test', now: NOW })).toBeNull();
    
    expect(guardSpecs({ records: once, projectId: 'proj_test', now: NOW }).map((guard) => guard.id)).toEqual([
      'mem_once',
    ]);

    const repeated = [
      correctionRecord('mem_repeat', { correction: detail({ remedy: '改坏后先报告', occurrences: 2 }) }),
    ];
    expect(projectGuards({ records: repeated, projectId: 'proj_test', now: NOW })!.ids).toEqual(['mem_repeat']);
    const required = [
      correctionRecord('mem_require', { correction: detail({ remedy: '改坏后先报告', enforcement: 'require' }) }),
    ];
    expect(projectGuards({ records: required, projectId: 'proj_test', now: NOW })!.ids).toEqual(['mem_require']);
  });

  it('drops resolved corrections and other owners', () => {
    const records = [
      correctionRecord('mem_resolved', { correction: detail({ status: 'resolved' }) }),
      correctionRecord('mem_other_project', { projectId: 'proj_other' }),
      correctionRecord('mem_user_guard', { scope: 'user', subjectId: 'user_1' }),
    ];
    expect(guardSpecs({ records, projectId: 'proj_test', now: NOW })).toEqual([]);
    expect(
      guardSpecs({ records, projectId: 'proj_test', subjectId: 'user_1', now: NOW }).map((guard) => guard.id),
    ).toEqual(['mem_user_guard']);
  });

  it('bounds every statement and the whole section', () => {
    const long = '每次提交前都必须先运行类型检查与单元测试，禁止跳过。'.repeat(3);
    const records = Array.from({ length: 20 }, (_, index) =>
      correctionRecord(`mem_${index}`, { correction: detail({ remedy: long, enforcement: 'require' }) }),
    );
    const specs = guardSpecs({ records, projectId: 'proj_test', now: NOW });
    expect(specs[0].statement.length).toBeLessThanOrEqual(GUARD_STATEMENT_CHARS);
    const section = projectGuards({ records, projectId: 'proj_test', now: NOW });
    expect(section!.tokens).toBeLessThanOrEqual(MEMORY_GUARDS_BUDGET_TOKENS);
    expect(section!.ids.length).toBeGreaterThan(0);
    expect(section!.ids.length).toBeLessThan(records.length);
  });
});
