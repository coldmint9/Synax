import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CorrectionDetail, MemoryRecord } from '../src/contracts.js';
import { MemoryService } from '../src/service.js';
import { MemoryStore } from '../src/store/jsonl-store.js';

const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'synax-memory-service-'));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function record(id: string, overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id,
    schema: 1,
    projectId: 'proj_test',
    kind: 'decision',
    title: `title ${id}`,
    content: `content ${id}`,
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

function detail(overrides: Partial<CorrectionDetail> = {}): CorrectionDetail {
  return {
    status: 'active',
    severity: 'medium',
    cause: 'review',
    enforcement: 'require',
    occurrences: 1,
    firstOccurredAt: '2026-09-01T00:00:00.000Z',
    lastOccurredAt: '2026-09-01T00:00:00.000Z',
    remedy: '先跑 typecheck 再提交',
    ...overrides,
  };
}

function seed(dir: string, records: MemoryRecord[]): void {
  const store = new MemoryStore({ rootDir: dir });
  store.open();
  store.append(records);
  store.release();
}

const baseInput = {
  projectId: 'proj_test',
  sessionId: 'sess_1',
  text: 'title mem_1',
  budgetTokens: 600,
  question: 'prompt' as const,
};

const origin = {
  source: 'agent' as const,
  sessionId: 'sess_1',
  runId: 'run_1',
  stepId: 'step_1',
  toolCallId: 'call_1',
};

describe('memory service', () => {
  it('returns null when the library is empty', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    expect(service.contribute(baseInput)).toBeNull();
    service.close();
  });

  it('never injects a record without a facet, but still finds it by search', () => {
    const dir = root();
    seed(dir, [record('mem_1'), record('mem_2', { title: 'unrelated', content: 'unrelated' })]);
    const service = new MemoryService({ rootDir: dir, budgetTokens: 600 });
    service.open();
    expect(service.contribute(baseInput)).toBeNull();
    expect(
      service
        .search({ projectId: 'proj_test', text: 'content mem_1', limit: 5 })
        .map((hit) => hit.record.id),
    ).toEqual(['mem_1']);
    service.close();
  });

  it('respects a budget too small for any record', () => {
    const dir = root();
    seed(dir, [record('mem_1')]);
    const service = new MemoryService({ rootDir: dir, budgetTokens: 1 });
    service.open();
    expect(service.contribute({ ...baseInput, budgetTokens: 1 })).toBeNull();
    service.close();
  });

  it('searches by project only', () => {
    const dir = root();
    seed(dir, [record('mem_1'), record('mem_other', { projectId: 'proj_other' })]);
    const service = new MemoryService({ rootDir: dir });
    service.open();
    const hits = service.search({ projectId: 'proj_test', text: 'title' });
    expect(hits.every((hit) => hit.record.projectId === 'proj_test')).toBe(true);
    service.close();
  });
});

describe('memory service write path', () => {
  const candidate = {
    projectId: 'proj_test',
    kind: 'decision' as const,
    title: '本地存储选择 JSONL',
    content: '会话历史写入 JSONL 追加日志，而不是 SQLite。',
    origin,
  };

  it('writes a record that the next search can see', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    const result = service.write(candidate);
    expect(result.status).toBe('created');
    const hits = service.search({ projectId: 'proj_test', text: '本地存储 JSONL' });
    const id = result.status === 'rejected' ? '' : result.record.id;
    expect(hits.map((hit) => hit.record.id)).toContain(id);
    service.close();
  });

  it('merges a second write with the same topic instead of duplicating', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    const first = service.write(candidate);
    const second = service.write({
      ...candidate,
      content: `${candidate.content} 代价是查询能力弱。`,
    });
    expect(first.status).toBe('created');
    expect(second.status).toBe('merged');
    expect(service.records.filter((record) => record.status === 'active')).toHaveLength(1);
    service.close();
  });

  it('replaces a contradicting record and keeps the trail', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    service.write(candidate);
    const second = service.write({
      ...candidate,
      content: '结论相反：改用 SQLite，因为需要范围查询与事务支持。',
    });
    expect(second.status).toBe('replaced');
    const records = service.records;
    const retired = records.find((record) => record.status === 'superseded');
    expect(retired).toBeDefined();
    expect(records.some((record) => record.status === 'active')).toBe(true);
    if (second.status === 'replaced') {
      expect(second.record.supersedes).toEqual([retired!.id]);
    }
    service.close();
  });

  it('rejects a secret without touching the store', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    const result = service.write({
      ...candidate,
      content: 'api key sk-abcdefghijklmnop1234',
    });
    expect(result).toEqual({ status: 'rejected', reason: 'secret' });
    expect(service.records).toHaveLength(0);
    service.close();
  });

  it('evicts the lowest scoring records when the project is full', () => {
    const dir = root();
    const service = new MemoryService({
      rootDir: dir,
      maxActivePerProject: 2,
      evictTo: 1,
    });
    service.open();
    service.write(candidate);
    service.write({
      ...candidate,
      title: '第二条',
      content: '另一个完全不同的结论，用于占位。',
    });
    expect(service.records.filter((record) => record.status === 'active')).toHaveLength(2);
    service.write({
      ...candidate,
      title: '第三条',
      content: '第三个不同的结论，触发淘汰。',
    });
    
    expect(
      service.records.filter((record) => record.status === 'active').length,
    ).toBeLessThanOrEqual(2);
    expect(service.records.some((record) => record.status === 'archived')).toBe(true);
    service.close();
  });

  it('removes a record by id', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    const created = service.write(candidate);
    if (created.status === 'rejected') throw new Error('unexpected rejection');
    expect(service.remove(created.record.id)).toBe(true);
    expect(service.records).toHaveLength(0);
    service.close();
  });
});

describe('memory correction write path', () => {
  const correction = {
    projectId: 'proj_test',
    kind: 'correction' as const,
    title: '提交前必须先跑类型检查',
    content: '上次提交没有跑类型检查，主分支构建失败，必须先本地跑 typecheck。',
    origin,
    correction: {
      cause: 'review' as const,
      severity: 'medium' as const,
      enforcement: 'require' as const,
      remedy: '先跑 npm run typecheck 再提交',
    },
  };

  it('keeps one active row for three reports of the same key', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    expect(service.write(correction).status).toBe('created');
    expect(service.write({ ...correction, content: `${correction.content} 复犯。` }).status).toBe(
      'merged',
    );
    expect(
      service
        .write({ ...correction, correction: { severity: 'low', enforcement: 'advise' } })
        .status,
    ).toBe('merged');

    const rows = service.records.filter((row) => row.kind === 'correction');
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('active');
    expect(rows[0].supersedes).toEqual([]);
    expect(rows[0].correction?.occurrences).toBe(3);
    
    expect(rows[0].correction?.severity).toBe('medium');
    expect(rows[0].correction?.enforcement).toBe('require');
    expect(rows[0].correction?.status).toBe('active');
    service.close();
  });

  it('lists active corrections and projects them as guards', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    service.write(correction);
    service.write({ ...correction, title: '另一条纠正内容', content: '另一条不同的纠正说明，用于占位。' });

    expect(service.listCorrections()).toHaveLength(2);
    expect(service.listCorrections({ projectId: 'proj_other' })).toHaveLength(0);
    expect(service.listCorrections({ status: 'resolved' })).toHaveLength(0);

    const guards = service.guards('proj_test');
    expect(guards).not.toBeNull();
    expect(guards!.content.startsWith('记忆守卫\n')).toBe(true);
    expect(guards!.content).toContain('先跑 npm run typecheck 再提交');
    service.close();
  });

  it('never lists a correction under another project', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    service.write(correction);
    expect(service.guards('proj_other')).toBeNull();
    service.close();
  });
});

describe('memory capacity with pinned rows', () => {
  it('keeps the pinned row and archives an unpinned neighbour', () => {
    const dir = root();
    const service = new MemoryService({
      rootDir: dir,
      maxActivePerProject: 3,
      evictTo: 2,
    });
    service.open();
    const pinned = service.write({
      projectId: 'proj_test',
      kind: 'decision',
      title: '固定保留的记录',
      content: '这条记录必须一直保留在提示中，不参与淘汰。',
      origin,
      pinned: true,
    });
    const filled = [
      { title: '第二条记录', content: '第二个不同的结论，用于占位。' },
      { title: '第三条记录', content: '第三个不同的结论，用于占位。' },
      { title: '第四条记录', content: '第四个不同的结论，触发淘汰。' },
    ];
    for (const fill of filled) {
      service.write({ projectId: 'proj_test', kind: 'decision', ...fill, origin });
    }

    if (pinned.status === 'rejected') throw new Error('unexpected rejection');
    expect(service.get(pinned.record.id)?.status).toBe('active');
    expect(service.records.some((row) => row.status === 'archived')).toBe(true);
    expect(
      service.records.filter((row) => row.status === 'active'),
    ).toHaveLength(3);
    service.close();
  });
});

describe('memory scope isolation', () => {
  const userCandidate = {
    projectId: 'proj_a',
    scope: 'user' as const,
    subjectId: 'user_1',
    kind: 'preference' as const,
    facet: 'preference' as const,
    title: '用户偏好中文回复',
    content: '用户要求解释先给结论，再补细节。',
    origin,
  };

  it('merges one user row across projects and finds it from both', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    const first = service.write(userCandidate);
    const second = service.write({ ...userCandidate, projectId: 'proj_b' });
    expect(first.status).toBe('created');
    expect(second.status).toBe('merged');
    expect(service.records.filter((row) => row.kind === 'preference')).toHaveLength(1);

    const id = first.status === 'rejected' ? '' : first.record.id;
    const fromA = service.search({
      projectId: 'proj_a',
      scope: 'user',
      subjectId: 'user_1',
      text: '中文回复',
    });
    const fromB = service.search({
      projectId: 'proj_b',
      scope: 'user',
      subjectId: 'user_1',
      text: '中文回复',
    });
    expect(fromA.map((hit) => hit.record.id)).toEqual([id]);
    expect(fromB.map((hit) => hit.record.id)).toEqual([id]);
    service.close();
  });

  it('does not leak a project row into another project', () => {
    const dir = root();
    seed(dir, [
      record('mem_a', { projectId: 'proj_a', title: '共享标题记录', content: '共享内容记录' }),
      record('mem_b', { projectId: 'proj_b', title: '共享标题记录', content: '共享内容记录' }),
    ]);
    const service = new MemoryService({ rootDir: dir });
    service.open();
    expect(
      service.search({ projectId: 'proj_a', text: '共享标题记录' }).map((hit) => hit.record.id),
    ).toEqual(['mem_a']);
    expect(
      service.search({ projectId: 'proj_b', text: '共享标题记录' }).map((hit) => hit.record.id),
    ).toEqual(['mem_b']);
    service.close();
  });

  it('keeps user rows out of project search and other subjects', () => {
    const dir = root();
    const service = new MemoryService({ rootDir: dir });
    service.open();
    const written = service.write(userCandidate);
    if (written.status === 'rejected') throw new Error('unexpected rejection');

    expect(
      service.search({ projectId: 'proj_a', text: '用户偏好中文回复' }),
    ).toEqual([]);
    expect(
      service.search({
        projectId: 'proj_a',
        scope: 'user',
        subjectId: 'user_2',
        text: '用户偏好中文回复',
      }),
    ).toEqual([]);
    expect(
      service.search({
        projectId: 'proj_a',
        scope: 'user',
        subjectId: 'user_1',
        text: '用户偏好中文回复',
      }).map((hit) => hit.record.id),
    ).toEqual([written.record.id]);
    service.close();
  });
});

describe('memory contribution sections', () => {
  it('leaves a record without a facet out of the prompt', () => {
    const dir = root();
    seed(dir, [record('mem_1')]);
    const service = new MemoryService({ rootDir: dir });
    service.open();
    expect(service.contribute(baseInput)).toBeNull();
    service.close();
  });

  it('renders a faceted record as a standing block', () => {
    const dir = root();
    seed(dir, [record('mem_1', { facet: 'decision' })]);
    const service = new MemoryService({ rootDir: dir });
    service.open();
    const plan = service.contribute(baseInput);
    expect(plan!.sections.map((section) => section.id)).toEqual(['project-brief']);
    expect(plan!.content).toContain('content mem_1');
    service.close();
  });

  it('orders standing sections before topic memory and stays consistent', () => {
    const dir = root();
    seed(dir, [
      record('mem_user', {
        scope: 'user',
        subjectId: 'user_1',
        kind: 'preference',
        facet: 'preference',
        title: '用户偏好中文回复',
        content: '用户要求解释先给结论，再补细节。',
      }),
      record('mem_brief', {
        kind: 'decision',
        facet: 'decision',
        title: '项目使用 JSONL 存储',
        content: '会话历史写入 JSONL 追加日志。',
      }),
      record('mem_guard', {
        kind: 'correction',
        title: '提交前先跑类型检查',
        content: '上次未跑类型检查导致构建失败。',
        correction: detail(),
      }),
    ]);
    const service = new MemoryService({ rootDir: dir });
    service.open();
    const plan = service.contribute({
      projectId: 'proj_test',
      sessionId: 'sess_1',
      text: '主题检索命中',
      budgetTokens: 600,
      question: 'prompt',
      subjectId: 'user_1',
    });

    expect(plan!.sections.map((section) => section.id)).toEqual([
      'user-profile',
      'project-brief',
      'memory-guards',
    ]);
    expect(plan!.content).toBe(plan!.sections.map((section) => section.content).join('\n\n'));
    expect(plan!.tokens).toBe(
      plan!.sections.reduce((sum, section) => sum + section.tokens, 0),
    );
    expect(plan!.includedIds).toEqual(
      expect.arrayContaining(['mem_user', 'mem_brief', 'mem_guard']),
    );
    service.close();
  });

  it('exposes the standing projections on their own', () => {
    const dir = root();
    seed(dir, [
      record('mem_user', { scope: 'user', subjectId: 'user_1', facet: 'identity' }),
      record('mem_brief', { facet: 'decision' }),
      record('mem_guard', { kind: 'correction', correction: detail() }),
    ]);
    const service = new MemoryService({ rootDir: dir });
    service.open();
    expect(service.profile('user', 'user_1')?.id).toBe('user-profile');
    expect(service.profile('project', undefined, 'proj_test')?.id).toBe('project-brief');
    expect(service.profile('project', undefined, 'proj_other')).toBeNull();
    expect(service.guards('proj_test')?.ids).toEqual(['mem_guard']);
    service.close();
  });
});

describe('distilled guideline promotion', () => {
  const guideline = (sessionId: string, content = '提交前先运行定向测试，再报告完成。') => ({
    projectId: 'proj_test',
    kind: 'convention' as const,
    title: '提交前先跑定向测试',
    content,
    facet: 'convention' as const,
    confidence: 0.9,
    origin: { source: 'distilled' as const, sessionId, runId: null, stepId: null, toolCallId: null },
  });
  const contribute = (service: MemoryService) =>
    service.contribute({
      projectId: 'proj_test',
      sessionId: 'reader',
      text: '',
      budgetTokens: 600,
      question: 'prompt',
    });

  it('keeps a stored distilled row out of search and the prompt', () => {
    const service = new MemoryService({ rootDir: root() });
    service.open();
    expect(service.write(guideline('sess_a')).status).toBe('created');
    
    expect(service.write(guideline('sess_a')).status).toBe('merged');

    const rows = service.records.filter((row) => row.status === 'active');
    expect(rows).toHaveLength(1);
    expect(rows[0].seenIn).toEqual(['sess_a']);
    expect(rows[0].origin.source).toBe('distilled');
    expect(contribute(service)).toBeNull();
    expect(
      service.search({ projectId: 'proj_test', text: '提交 定向测试' }).map((hit) => hit.record.id),
    ).not.toContain(rows[0].id);
    service.close();
  });

  it('merges a second session into one stored row, but still keeps it out of the prompt', () => {
    const service = new MemoryService({ rootDir: root() });
    service.open();
    service.write(guideline('sess_a'));
    
    const second = service.write(guideline('sess_b', '任何改动在提交之前都要先跑相关测试。'));
    expect(second.status).toBe('merged');

    const rows = service.records.filter((row) => row.status === 'active');
    expect(rows).toHaveLength(1);
    expect(rows[0].seenIn).toEqual(['sess_a', 'sess_b']);
    expect(rows[0].content).toBe('提交前先运行定向测试，再报告完成。');
    expect(rows[0].origin.source).toBe('distilled');
    expect(contribute(service)).toBeNull();
    expect(
      service.search({ projectId: 'proj_test', text: '提交 定向测试' }).map((hit) => hit.record.id),
    ).not.toContain(rows[0].id);
    service.close();
  });

  it('promotes it at once when it is written explicitly', () => {
    const service = new MemoryService({ rootDir: root() });
    service.open();
    service.write(guideline('sess_a'));
    const explicit = service.write({
      ...guideline('sess_a'),
      origin: { source: 'agent', sessionId: 'sess_a', runId: null, stepId: null, toolCallId: null },
    });
    expect(explicit.status).toBe('merged');
    const rows = service.records.filter((row) => row.status === 'active');
    expect(rows).toHaveLength(1);
    expect(rows[0].origin.source).toBe('agent');
    expect(contribute(service)?.includedIds).toEqual([rows[0].id]);
    service.close();
  });
});

describe('injection counting', () => {
  it('counts a row once per session when it reaches a prompt', () => {
    const dir = root();
    seed(dir, [record('mem_1', { facet: 'decision' })]);
    const service = new MemoryService({ rootDir: dir });
    service.open();

    const plan = service.contribute(baseInput);
    expect(plan!.includedIds).toEqual(['mem_1']);
    expect(service.get('mem_1')!.stats.retrievals).toBe(1);

    
    service.contribute(baseInput);
    expect(service.get('mem_1')!.stats.retrievals).toBe(1);

    
    service.contribute({ ...baseInput, sessionId: 'sess_2' });
    const row = service.get('mem_1')!;
    expect(row.stats.retrievals).toBe(2);
    expect(row.stats.lastRetrievedAt).not.toBeNull();
    service.close();
  });

  it('leaves the counter alone when nothing was rendered', () => {
    const dir = root();
    seed(dir, [record('mem_1')]);
    const service = new MemoryService({ rootDir: dir });
    service.open();
    expect(service.contribute(baseInput)).toBeNull();
    expect(service.get('mem_1')!.stats.retrievals).toBe(0);
    service.close();
  });
});
