import { beforeEach, describe, expect, it } from 'vitest';
import type { ToolExecutionInput } from '../contracts.js';
import { AgentValidationError } from '../runtime-errors.js';
import {
  MEMORY_WRITES_PER_RUN,
  createMemoryWriteTool,
  resetMemoryWriteRateLimit,
  type MemoryWritePortResult,
} from './memory.js';

const args = {
  kind: 'decision' as const,
  title: '本地存储选择 JSONL',
  content: '会话历史写入 JSONL 追加日志，而不是 SQLite。',
};

function input(runId: string | null, payload = args): ToolExecutionInput {
  return {
    sessionId: 'sess_1',
    runId,
    stepId: 'step_1',
    toolCallId: 'call_1',
    toolId: 'memory.write',
    category: 'task',
    mutability: 'task',
    args: payload,
  };
}

function createTool(result: MemoryWritePortResult, seen: unknown[] = []) {
  return createMemoryWriteTool(
    {
      write: (candidate) => {
        seen.push(candidate);
        return result;
      },
    },
    { resolveProjectId: () => 'proj_test' },
  );
}

beforeEach(() => {
  resetMemoryWriteRateLimit();
});

describe('memory.write tool', () => {
  it('tells the model which kind produces a user profile', () => {
    const tool = createTool({ status: 'created', record: { id: 'mem_1', title: args.title } });
    expect(tool.description).toContain('user-level preference');
    expect(tool.progressiveDetails).toContain('preference = a user-level habit');
  });

  it('reports created, merged and replaced outcomes', async () => {
    for (const status of ['created', 'merged', 'replaced'] as const) {
      const tool = createTool({ status, record: { id: 'mem_1', title: args.title } });
      const result = await tool.execute(input(`run_${status}`));
      expect(result.result).toMatchObject({ status, id: 'mem_1' });
      expect(result.artifacts).toEqual([]);
    }
  });

  it('passes the session project and origin to the port', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const tool = createTool({ status: 'created', record: { id: 'mem_1', title: args.title } }, seen);
    await tool.execute(input('run_origin'));
    expect(seen[0]).toMatchObject({
      projectId: 'proj_test',
      kind: 'decision',
      origin: { source: 'agent', sessionId: 'sess_1', runId: 'run_origin', stepId: 'step_1' },
    });
  });

  it('surfaces a policy rejection as blocked instead of failing the step', async () => {
    const tool = createTool({ status: 'rejected', reason: 'secret' });
    const result = await tool.execute(input('run_reject'));
    expect(result.outcome).toBe('blocked');
    expect(result.displaySummary).toContain('secret');
  });

  it(`allows ${MEMORY_WRITES_PER_RUN} writes per run and then refuses`, async () => {
    const tool = createTool({ status: 'created', record: { id: 'mem_1', title: args.title } });
    for (let index = 0; index < MEMORY_WRITES_PER_RUN; index += 1) {
      await tool.execute(input('run_limit'));
    }
    await expect(tool.execute(input('run_limit'))).rejects.toBeInstanceOf(AgentValidationError);
  });

  it('counts each run separately', async () => {
    const tool = createTool({ status: 'created', record: { id: 'mem_1', title: args.title } });
    for (let index = 0; index < MEMORY_WRITES_PER_RUN; index += 1) {
      await tool.execute(input('run_a'));
    }
    await expect(tool.execute(input('run_b'))).resolves.toBeDefined();
  });

  it('awaits a port that persists through another process', async () => {
    const tool = createMemoryWriteTool(
      {
        write: async () => {
          await Promise.resolve();
          return { status: 'created', record: { id: 'mem_async', title: args.title } };
        },
      },
      { resolveProjectId: () => 'proj_test' },
    );
    const result = await tool.execute(input('run_async'));
    expect(result.result).toMatchObject({ status: 'created', id: 'mem_async' });
  });

  it('surfaces an unavailable host as blocked instead of throwing', async () => {
    const tool = createMemoryWriteTool(
      { write: async () => ({ status: 'rejected', reason: 'unavailable' }) },
      { resolveProjectId: () => 'proj_test' },
    );
    const result = await tool.execute(input('run_unavailable'));
    expect(result.outcome).toBe('blocked');
    expect(result.displaySummary).toContain('unavailable');
  });
});
