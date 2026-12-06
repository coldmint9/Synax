import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryWriteCandidate } from '../../../../../packages/memory/src/contracts.js';
import {
  pendingMemoryWriteCount,
  requestParentMemoryWrite,
  resetParentMemoryWrites,
  resolveParentMemoryWrite,
} from './memory-write-request.js';







type SendFn = (message: unknown, callback?: (error: Error | null) => void) => boolean;

const candidate: MemoryWriteCandidate = {
  projectId: 'proj_test',
  kind: 'decision',
  title: '记忆写入由宿主进程负责',
  content: '会话子进程通过 IPC 请求宿主进程写入记忆库。',
  origin: {
    source: 'agent',
    sessionId: 'sess_1',
    runId: 'run_1',
    stepId: 'step_1',
    toolCallId: 'call_1',
  },
};

const originalSend = process.send;
const originalChildFlag = process.env.SYNAX_AGENT_SESSION_CHILD;
const originalInit = process.env.AGENT_SESSION_INIT;

function stubSend(): Array<Record<string, unknown>> {
  const sent: Array<Record<string, unknown>> = [];
  (process as { send?: SendFn }).send = (message) => {
    sent.push(message as Record<string, unknown>);
    return true;
  };
  return sent;
}

beforeEach(() => {
  delete (process as { send?: SendFn }).send;
  delete process.env.AGENT_SESSION_INIT;
  process.env.SYNAX_AGENT_SESSION_CHILD = '1';
});

afterEach(() => {
  resetParentMemoryWrites();
  if (originalSend) process.send = originalSend;
  else delete (process as { send?: SendFn }).send;
  if (originalChildFlag === undefined) delete process.env.SYNAX_AGENT_SESSION_CHILD;
  else process.env.SYNAX_AGENT_SESSION_CHILD = originalChildFlag;
  if (originalInit === undefined) delete process.env.AGENT_SESSION_INIT;
  else process.env.AGENT_SESSION_INIT = originalInit;
  vi.useRealTimers();
});

describe('worker memory write requests', () => {
  it('sends one request and resolves with the host answer', async () => {
    const sent = stubSend();
    const pending = requestParentMemoryWrite(candidate);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'memory:write',
      sessionId: 'sess_1',
      candidate: { projectId: 'proj_test', title: candidate.title },
    });
    expect(pendingMemoryWriteCount()).toBe(1);

    resolveParentMemoryWrite({
      requestId: sent[0].requestId as string,
      result: { status: 'rejected', reason: 'quota' },
    });

    await expect(pending).resolves.toEqual({ status: 'rejected', reason: 'quota' });
    expect(pendingMemoryWriteCount()).toBe(0);
  });

  it('ignores answers for unknown requests', async () => {
    stubSend();
    const pending = requestParentMemoryWrite(candidate);
    resolveParentMemoryWrite({
      requestId: 'not-a-request',
      result: { status: 'rejected', reason: 'quota' },
    });
    expect(pendingMemoryWriteCount()).toBe(1);
    resolveParentMemoryWrite({ requestId: 'not-a-request' });
    resetParentMemoryWrites();
    await expect(pending).resolves.toEqual({ status: 'rejected', reason: 'unavailable' });
  });

  it('degrades to unavailable when the host never answers', async () => {
    stubSend();
    vi.useFakeTimers();
    const pending = requestParentMemoryWrite(candidate, 1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toEqual({ status: 'rejected', reason: 'unavailable' });
    expect(pendingMemoryWriteCount()).toBe(0);
  });

  it('degrades immediately outside a worker process', async () => {
    const sent = stubSend();
    process.env.SYNAX_AGENT_SESSION_CHILD = '0';
    await expect(requestParentMemoryWrite(candidate)).resolves.toEqual({
      status: 'rejected',
      reason: 'unavailable',
    });
    expect(sent).toHaveLength(0);
  });

  it('refuses a candidate that cannot be routed to a session', async () => {
    const sent = stubSend();
    await expect(
      requestParentMemoryWrite({
        ...candidate,
        origin: { ...candidate.origin, sessionId: null },
      }),
    ).resolves.toEqual({ status: 'rejected', reason: 'unavailable' });
    expect(sent).toHaveLength(0);
  });

  it('routes by the worker session and keeps the fact origin', async () => {
    const sent = stubSend();
    
    process.env.AGENT_SESSION_INIT = JSON.stringify({
      sessionId: 'sess_worker',
      projectId: 'proj_test',
      workDir: '/tmp/work',
    });
    const subagentCandidate: MemoryWriteCandidate = {
      ...candidate,
      origin: { ...candidate.origin, sessionId: 'sess_subagent' },
    };

    const pending = requestParentMemoryWrite(subagentCandidate);

    expect(sent).toHaveLength(1);
    expect(sent[0].sessionId).toBe('sess_worker');
    expect(
      (sent[0].candidate as MemoryWriteCandidate).origin.sessionId,
    ).toBe('sess_subagent');
    resolveParentMemoryWrite({
      requestId: sent[0].requestId as string,
      result: { status: 'rejected', reason: 'quota' },
    });
    await expect(pending).resolves.toEqual({ status: 'rejected', reason: 'quota' });
  });
});
