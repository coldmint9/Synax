import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryService } from '../../../../../packages/memory/src/service.js';
import type { CorrectionAnalysis } from '../memory-correction-model.js';
import {
  analyzeCorrectionForRun,
  createMemoryCorrectionLoop,
  detectCorrectionCandidate,
  resetCorrectionRunDedupe,
  type MemoryCorrectionWriter,
} from '../memory-correction.js';
import {
  enforcementForOccurrences,
  evaluateGuards,
} from '../memory-guard-policy.js';
import type {
  GuardSpec,
  MemoryRecord,
  MemoryWriteCandidate,
} from '../../../../../packages/memory/src/contracts.js';
import { createMemoryGuardAudit } from '../memory-guard-audit.js';

const NOW = '2026-11-06T00:00:00.000Z';
const roots: string[] = [];

function service(): MemoryService {
  const root = mkdtempSync(path.join(tmpdir(), 'synax-correction-'));
  roots.push(root);
  const instance = new MemoryService({ rootDir: root });
  instance.open();
  return instance;
}

function guard(overrides: Partial<GuardSpec> = {}): GuardSpec {
  return {
    id: 'guard-1',
    statement: '不要回滚未提交的改动',
    severity: 'high',
    enforcement: 'advise',
    occurrences: 1,
    lastOccurredAt: NOW,
    rules: [{ tool: 'bash', commandRegex: 'git\\s+(checkout|reset)' }],
    ...overrides,
  };
}

function analysis(overrides: Partial<CorrectionAnalysis> = {}): CorrectionAnalysis {
  return {
    did: '执行 git checkout -- src/app.tsx 丢弃了未提交改动',
    expected: '先报告，再等我确认',
    violated: '不要动未提交的改动',
    rootCause: 'rule-ignored',
    lesson: '改坏后先报告，不自行回滚',
    guardRules: [{ tool: 'bash', commandRegex: 'git\\s+(checkout|reset)' }],
    severity: 'high',
    ...overrides,
  };
}

const request = (runId: string) => ({
  sessionId: 'session-1',
  runId,
  projectId: 'project-1',
  userText: '你搞错了，我说过不要动未提交的文件',
  recentMessages: [
    { role: 'user' as const, content: '帮我把这个页面改完' },
    { role: 'assistant' as const, content: '已经改好并回滚了冲突文件' },
  ],
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  resetCorrectionRunDedupe();
});

describe('correction detection', () => {
  it('treats explicit pushback as a correction', () => {
    const result = detectCorrectionCandidate(
      '你搞错了，我说过永远不要动未提交的文件',
    );
    expect(result.verdict).toBe('explicit');
    expect(result.bottomLine).toBe(true);
    expect(result.quote).toContain('不要动未提交');
  });

  it('keeps a vague complaint ambiguous instead of inventing a rule', () => {
    expect(detectCorrectionCandidate('感觉不太行').verdict).toBe('ambiguous');
  });

  it('treats a redo order as explicit and a challenge as ambiguous', () => {
    const replied = [{ role: 'assistant' as const, content: '按方案 A 改完了' }];
    expect(detectCorrectionCandidate('这个方案不行，重做', replied).verdict).toBe('explicit');
    
    expect(detectCorrectionCandidate('你凭什么这么改？', replied).verdict).toBe('ambiguous');
  });

  it('does not treat a bare prohibition or a normal request as pushback', () => {
    expect(detectCorrectionCandidate('不要用 mock').verdict).toBe('none');
    expect(detectCorrectionCandidate('帮我修一下这个 bug').verdict).toBe('none');
  });
});

describe('guard policy', () => {
  it('maps occurrences to the escalation ladder', () => {
    expect(enforcementForOccurrences(1)).toBe('advise');
    expect(enforcementForOccurrences(2)).toBe('require');
    expect(enforcementForOccurrences(3)).toBe('block');
  });

  it('warns for advise, blocks for require/block, and ignores unrelated tools', () => {
    const advise = evaluateGuards({
      projectId: 'project-1',
      toolId: 'bash',
      args: { command: 'git checkout -- src/app.tsx' },
      specs: [guard()],
    });
    expect(advise.action).toBe('warn');
    expect(advise.statement).toContain('未提交');

    const require = evaluateGuards({
      projectId: 'project-1',
      toolId: 'bash',
      args: { command: 'git reset --hard' },
      specs: [guard({ enforcement: 'require' })],
    });
    expect(require.action).toBe('block');
    expect(require.stage).toBe('require');
    expect(require.alternative).toBeTruthy();

    const unrelated = evaluateGuards({
      projectId: 'project-1',
      toolId: 'file.read',
      args: { path: 'src/app.tsx' },
      specs: [guard()],
    });
    expect(unrelated.action).toBe('allow');
  });

  it('matches file paths and refuses an overbroad rule', () => {
    const byPath = evaluateGuards({
      projectId: 'project-1',
      toolId: 'patch',
      args: { changes: [{ path: 'sub/dir/file.lock' }] },
      specs: [guard({ rules: [{ pathGlob: '**/*.lock' }] })],
    });
    expect(byPath.action).toBe('warn');

    const overbroad = evaluateGuards({
      projectId: 'project-1',
      toolId: 'bash',
      args: { command: 'ls -la' },
      specs: [guard({ rules: [{ commandRegex: '.*' }] })],
    });
    expect(overbroad.action).toBe('allow');
  });
});


function correctionRecord(overrides: Partial<NonNullable<MemoryRecord["correction"]>> = {}): MemoryRecord {
  return {
    schema: 1,
    id: 'guard-1',
    projectId: 'project-1',
    kind: 'correction',
    title: '纠正·不要回滚未提交的改动',
    content: '用户指出：不要回滚未提交的改动。',
    tags: [],
    confidence: 0.9,
    key: 'correction-key',
    origin: { source: 'user', sessionId: null, runId: null, stepId: null, toolCallId: null },
    supersedes: [],
    stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
    status: 'active',
    createdAt: NOW,
    updatedAt: NOW,
    expiresAt: null,
    correction: {
      status: 'active',
      severity: 'high',
      cause: 'user',
      enforcement: 'advise',
      occurrences: 1,
      firstOccurredAt: NOW,
      lastOccurredAt: NOW,
      remedy: '改坏后先报告，不自行回滚',
      ...overrides,
    },
  };
}

function guardSpec(): GuardSpec {
  return {
    id: 'guard-1',
    statement: '不要回滚未提交的改动',
    severity: 'high',
    enforcement: 'advise',
    occurrences: 1,
    lastOccurredAt: NOW,
    rules: [{ tool: 'bash', commandRegex: 'git\\s+checkout' }],
  };
}

describe('guard audit', () => {
  it('escalates once for a repeat action and then stops for that run', async () => {
    const captured: MemoryWriteCandidate[] = [];
    const audit = createMemoryGuardAudit({
      enabled: () => true,
      projectId: () => 'project-1',
      subjectId: () => 'local',
      guardSpecs: () => [guardSpec()],
      record: () => correctionRecord(),
      runActions: () => [{ toolId: 'bash', args: { command: 'git checkout -- src/a.ts' } }],
      write: (candidate) => {
        captured.push(candidate);
        return {
          status: 'merged',
          record: correctionRecord({ occurrences: 2, enforcement: 'require' }),
        };
      },
    });

    const first = await audit.auditRun('session-1', 'run-1');
    expect(first.status).toBe('escalated');
    expect(first.escalations[0]).toMatchObject({ guardId: 'guard-1', occurrences: 2, enforcement: 'require' });
    expect(captured[0]?.correction?.enforcement).toBe('require');

    const second = await audit.auditRun('session-1', 'run-1');
    expect(second.status).toBe('unchanged');
    expect(second.escalations).toEqual([]);
  });

  it('never escalates an exception, a resolved row, or a disabled audit', async () => {
    const write = vi.fn(() => ({
      status: 'merged' as const,
      record: correctionRecord({ occurrences: 2 }),
    }));
    const makeAudit = (record: MemoryRecord, enabled = true) =>
      createMemoryGuardAudit({
        enabled: () => enabled,
        projectId: () => 'project-1',
        guardSpecs: () => [guardSpec()],
        record: () => record,
        runActions: () => [{ toolId: 'bash', args: { command: 'git checkout -- src/a.ts' } }],
        write,
      });

    expect((await makeAudit(correctionRecord({ status: 'exception' })).auditRun('s', 'r1')).status).toBe('unchanged');
    expect((await makeAudit(correctionRecord({ status: 'resolved' })).auditRun('s', 'r2')).status).toBe('unchanged');
    expect((await makeAudit(correctionRecord(), false).auditRun('s', 'r3')).status).toBe('inactive');
    expect(write).not.toHaveBeenCalled();
  });
});

describe('correction loop', () => {
  it('records once, merges a repeat, and keeps the attribution fields', async () => {
    const store = service();
    const writer: MemoryCorrectionWriter = (candidate) => store.write(candidate);

    const first = await analyzeCorrectionForRun(request('run-1'), {
      enabled: () => true,
      analyze: async () => analysis(),
      writer,
      subjectId: 'local',
    });
    expect(first.status).toBe('recorded');

    let rows = store.listCorrections({ projectId: 'project-1', status: 'any' });
    expect(rows).toHaveLength(1);
    expect(rows[0].correction?.did).toContain('src/app.tsx');
    expect(rows[0].correction?.lesson).toContain('先报告');
    expect(rows[0].correction?.guardRules?.[0]?.tool).toBe('bash');
    expect(rows[0].correction?.occurrences).toBe(1);

    const second = await analyzeCorrectionForRun(request('run-2'), {
      enabled: () => true,
      analyze: async () => analysis({ did: '又一次回滚了未提交改动' }),
      writer,
      subjectId: 'local',
    });
    expect(second.status).toBe('recorded');

    rows = store.listCorrections({ projectId: 'project-1', status: 'any' });
    expect(rows).toHaveLength(1);
    expect(rows[0].correction?.occurrences).toBe(2);
    store.close();
  });

  it('stores nothing when attribution fails, the lesson is not general, or nothing was rejected', async () => {
    const store = service();
    const writer: MemoryCorrectionWriter = (candidate) => store.write(candidate);

    expect(
      (
        await analyzeCorrectionForRun(request('run-disabled'), {
          enabled: () => false,
          analyze: async () => analysis(),
          writer,
        })
      ).status,
    ).toBe('disabled');

    
    const unattributed = await analyzeCorrectionForRun(request('run-model-null'), {
      enabled: () => true,
      analyze: async () => null,
      writer,
    });
    expect(unattributed.status).toBe('failed');
    expect(unattributed.reason).toBe('model');

    
    const specific = await analyzeCorrectionForRun(request('run-specific'), {
      enabled: () => true,
      analyze: async () => analysis({ lesson: '不要再改 src/app.tsx 里的按钮位置' }),
      writer,
    });
    expect(specific.status).toBe('failed');
    expect(specific.reason).toBe('not-general');
    expect(store.listCorrections({ projectId: 'project-1', status: 'any' })).toHaveLength(0);

    expect(
      (
        await analyzeCorrectionForRun(
          { ...request('run-ambiguous'), userText: '感觉不太行' },
          { enabled: () => true, analyze: async () => analysis(), writer },
        )
      ).status,
    ).toBe('ambiguous');

    
    expect(store.listCorrections({ projectId: 'project-1', status: 'any' })).toHaveLength(0);
    store.close();
  });

  it('never analyses a run the runtime started itself', async () => {
    let analysed = 0;
    const loop = createMemoryCorrectionLoop({
      enabled: () => true,
      projectId: () => 'project-1',
      
      transcript: () => ({
        userText: '我说过不要动未提交的文件，你又回滚了',
        assistantText: '已回滚。',
        injected: true,
      }),
      analyze: async (input) => {
        analysed += 1;
        return analyzeCorrectionForRun(input, { enabled: () => true, analyze: async () => analysis() });
      },
    });
    const result = await loop.analyzeRun('session-1', 'run-injected');
    expect(result.status).toBe('none');
    expect(analysed).toBe(0);
  });
});
