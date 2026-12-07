import { describe, expect, it, vi } from 'vitest';
import { asSchema } from '../../../infrastructure/llm-runtime/tool-schema.js';
import type { AgentSession } from '../contracts.js';
import { SessionControlError } from '../session-control/errors.js';
import { agentRuntimeStore } from '../session-store.js';
import { isToolMountedForSession } from '../tool-mount-policy.js';
import {
  createSessionControlTool,
  createSessionControlTools,
  createSessionSendTool,
  createSessionTailTool,
  createSessionWaitTool,
} from '../tools/session-control.js';

const NOW = '2026-11-24T00:00:00.000Z';

function session(overrides: Partial<AgentSession> & { id: string }): AgentSession {
  return {
    projectId: 'project-alpha',
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: 'synax',
    status: 'completed',
    title: overrides.id,
    prompt: 'do the thing',
    contextSnapshotId: null,
    thinkingMode: 'standard',
    permissionRules: [],
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: NOW,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    mcpServerIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    sessionMetadata: {},
    ...overrides,
  };
}

const input = (args: unknown = {}, sessionId = 'actor', abortSignal?: AbortSignal) =>
  ({ sessionId, args, abortSignal }) as never;

describe('session control tools', () => {
  const sessionControlTools = createSessionControlTools(async () => ({
    tail: async () => {
      throw new Error('not used');
    },
    wait: async () => {
      throw new Error('not used');
    },
    send: async () => {
      throw new Error('not used');
    },
    control: async () => {
      throw new Error('not used');
    },
  }));

  it('registers four capabilities with the right gates', () => {
    expect(sessionControlTools.map((tool) => tool.id)).toEqual([
      'session.tail',
      'session.wait',
      'session.send',
      'session.control',
    ]);
    for (const tool of sessionControlTools.slice(0, 2))
      expect(tool).toMatchObject({
        category: 'read',
        internalGate: 'none',
        mutability: 'read',
        resumeBehavior: 'auto',
      });
    for (const tool of sessionControlTools.slice(2))
      expect(tool).toMatchObject({
        category: 'task',
        internalGate: 'task',
        mutability: 'task',
        resumeBehavior: 'auto',
      });
    for (const tool of sessionControlTools) expect(tool.description.trim()).not.toBe('');
    expect(sessionControlTools[1].executionTimeoutMs).toBeGreaterThanOrEqual(130_000);
  });

  it('publishes a flat object root for every input', async () => {
    for (const tool of sessionControlTools) {
      const json = await asSchema(tool.inputSchema).jsonSchema;
      expect(json, tool.id).toMatchObject({ type: 'object' });
      expect(json, tool.id).not.toHaveProperty('oneOf');
      expect(json, tool.id).not.toHaveProperty('anyOf');
    }
  });

  it('tails through the service and summarizes the run', async () => {
    const tail = vi.fn(async () => ({
      sessionId: 'target',
      title: null,
      projectId: 'project-alpha',
      status: 'running' as const,
      activeRunId: 'run-1',
      run: {
        id: 'run-1',
        status: 'running' as const,
        startedAt: NOW,
        completedAt: null,
        currentStep: 2,
        model: null,
      },
      toolCalls: [],
      totalCount: 3,
      truncated: true,
      nextAfter: 'c3',
    }));
    const tool = createSessionTailTool(async () => ({ tail }));
    const result = await tool.execute(input({ sessionId: 'target' }));
    expect(tail).toHaveBeenCalledWith({ sessionId: 'target', limit: 20 });
    expect(result.displaySummary).toBe('活动 running · 工具调用 0/3 · 已截断');
  });

  it('defaults the send delivery to auto and reports the path', async () => {
    const send = vi.fn(async () => ({
      sessionId: 'target',
      title: 'Target',
      status: 'running' as const,
      delivery: 'injected' as const,
      activeRunId: 'run-1',
      queueSize: 0,
      duplicate: false,
      messageChars: 12,
    }));
    const tool = createSessionSendTool(async () => ({ send }));
    const result = await tool.execute(input({ sessionId: 'target', text: 'hello' }));
    expect(send).toHaveBeenCalledWith(
      { sessionId: 'target', text: 'hello', delivery: 'auto' },
      'actor',
    );
    expect(result.displaySummary).toBe('已注入 → Target');
  });

  it('forwards the abort signal of a wait', async () => {
    const wait = vi.fn(async () => ({
      items: [
        {
          id: 'target',
          title: null,
          status: 'completed' as const,
          activeRunId: null,
          settled: true,
        },
      ],
      missing: [],
      timedOut: false,
      waitedMs: 10,
    }));
    const controller = new AbortController();
    const tool = createSessionWaitTool(async () => ({ wait }));
    const result = await tool.execute(
      input({ sessionIds: ['target'] }, 'actor', controller.signal),
    );
    expect(wait).toHaveBeenCalledWith(
      { sessionIds: ['target'], timeoutMs: 30_000 },
      controller.signal,
    );
    expect(result.displaySummary).toBe('等待 1/1');
  });

  it('summarizes every control action', async () => {
    const results = [
      { action: 'stop' as const, sessionId: 's', status: 'interrupted' as const, activeRunId: null, reason: 'r' },
      { action: 'archive' as const, sessionId: 's', archivedSessionIds: ['s', 'child'], archivedAt: NOW },
      { action: 'unarchive' as const, sessionId: 's', restoredSessionIds: ['s'] },
      { action: 'rename' as const, sessionId: 's', title: 'New' },
      { action: 'pin' as const, sessionId: 's', pinned: true },
      { action: 'unpin' as const, sessionId: 's', pinned: false },
      {
        action: 'create' as const,
        sessionId: 'new',
        title: null,
        projectId: 'project-alpha',
        status: 'queued' as const,
        activeRunId: 'run-new',
      },
    ];
    const expected = [
      '已停止 s · interrupted',
      '已归档 2 个会话',
      '已恢复 1 个会话',
      '已重命名为 New',
      '已置顶 s',
      '已取消置顶 s',
      '已创建会话 new',
    ];
    for (const [index, result] of results.entries()) {
      const tool = createSessionControlTool(
        async () => ({ control: vi.fn(async () => result) }),
      );
      const output = await tool.execute(input({ action: 'pin', sessionId: 's' }));
      expect(output.displaySummary).toBe(expected[index]);
    }
  });

  it('maps a refused precondition and lets an internal error surface', async () => {
    const blocked = createSessionSendTool(async () => ({
      send: async () => {
        throw new SessionControlError('TARGET_STOPPED', 'stopped by the user');
      },
    }));
    expect(
      await blocked.execute(input({ sessionId: 'target', text: 'hello' })),
    ).toMatchObject({
      outcome: 'blocked',
      result: { code: 'TARGET_STOPPED', error: 'stopped by the user' },
    });

    const failed = createSessionSendTool(async () => ({
      send: async () => {
        throw new SessionControlError('CREATE_REJECTED', 'rejected', 'failed');
      },
    }));
    expect(
      await failed.execute(input({ sessionId: 'target', text: 'hello' })),
    ).toMatchObject({ outcome: 'failed' });

    const broken = createSessionSendTool(async () => ({
      send: async () => {
        throw new Error('boom');
      },
    }));
    await expect(
      broken.execute(input({ sessionId: 'target', text: 'hello' })),
    ).rejects.toThrow('boom');
  });
});

describe('control-plane mount policy', () => {
  it('mounts the actuators for a root conversation only', () => {
    const root = session({ id: 'root' });
    const member = session({
      id: 'member',
      sessionMetadata: { flow: { role: 'member' } },
    });
    expect(isToolMountedForSession(root, { id: 'session.send' })).toBe(true);
    expect(isToolMountedForSession(root, { id: 'session.control' })).toBe(true);
    expect(isToolMountedForSession(member, { id: 'session.send' })).toBe(false);
    expect(isToolMountedForSession(member, { id: 'session.control' })).toBe(false);
    
    
    const parent = agentRuntimeStore.createSession(session({ id: 'mount-parent' }));
    try {
      const child = session({ id: 'child', parentSessionId: parent.id });
      expect(isToolMountedForSession(child, { id: 'session.send' })).toBe(false);
      expect(isToolMountedForSession(child, { id: 'session.control' })).toBe(false);
      
      expect(isToolMountedForSession(child, { id: 'session.tail' })).toBe(true);
    } finally {
      agentRuntimeStore.deleteSessionTree(parent.id);
    }
    expect(isToolMountedForSession(member, { id: 'session.wait' })).toBe(true);
  });
});
