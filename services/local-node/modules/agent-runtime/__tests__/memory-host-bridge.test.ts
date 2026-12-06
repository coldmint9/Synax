import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  MemoryWriteCandidate,
  MemoryWriteResult,
} from '../../../../../packages/memory/src/contracts.js';
import {
  memoryHostWritable,
  resetMemoryHostBridge,
  setMemoryDistillTrigger,
  setMemoryHostWriter,
  triggerMemoryDistill,
  writeMemoryThroughHost,
} from '../memory-host-bridge.js';

const candidate: MemoryWriteCandidate = {
  projectId: 'proj_test',
  kind: 'decision',
  title: '记忆写入由宿主进程负责',
  content: '会话子进程通过端口把写入请求交给持有存储锁的宿主进程。',
  origin: {
    source: 'agent',
    sessionId: 'sess_1',
    runId: 'run_1',
    stepId: 'step_1',
    toolCallId: 'call_1',
  },
};

afterEach(() => {
  resetMemoryHostBridge();
});

describe('memory host bridge', () => {
  it('answers unavailable while no writer is wired', async () => {
    expect(memoryHostWritable()).toBe(false);
    await expect(writeMemoryThroughHost(candidate)).resolves.toEqual({
      status: 'rejected',
      reason: 'unavailable',
    });
  });

  it('forwards the candidate to the registered writer', async () => {
    const result: MemoryWriteResult = { status: 'rejected', reason: 'quota' };
    const writer = vi.fn(async () => result);
    setMemoryHostWriter(writer);

    expect(memoryHostWritable()).toBe(true);
    await expect(writeMemoryThroughHost(candidate)).resolves.toBe(result);
    expect(writer).toHaveBeenCalledWith(candidate);
  });

  it('degrades a throwing writer instead of failing the tool call', async () => {
    setMemoryHostWriter(() => {
      throw new Error('store exploded');
    });
    await expect(writeMemoryThroughHost(candidate)).resolves.toEqual({
      status: 'rejected',
      reason: 'unavailable',
    });
  });

  it('forwards turn-end triggers only when wired', () => {
    const trigger = vi.fn();
    triggerMemoryDistill('sess_1', 'run_1');
    expect(trigger).not.toHaveBeenCalled();

    setMemoryDistillTrigger(trigger);
    triggerMemoryDistill('sess_1', 'run_1');
    expect(trigger).toHaveBeenCalledWith('sess_1', 'run_1');
  });

  it('swallows a failing trigger so the stream still ends cleanly', () => {
    setMemoryDistillTrigger(() => {
      throw new Error('session vanished');
    });
    expect(() => triggerMemoryDistill('sess_1', 'run_1')).not.toThrow();
  });
});
