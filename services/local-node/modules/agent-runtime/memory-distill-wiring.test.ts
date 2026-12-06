import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryDistill, MEMORY_DISTILL_HOOK_ID } from './memory-distill-wiring.js';
import { sessionHooks } from './session-hooks.js';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('distillation wiring', () => {
  afterEach(() => {
    sessionHooks.unregister(MEMORY_DISTILL_HOOK_ID);
  });

  it('does not register or write on run:completed, even in full mode', async () => {
    const written: string[] = [];
    let modelCalls = 0;
    const distill = createMemoryDistill({
      mode: () => 'full',
      write: () => (candidate) => {
        written.push(candidate.title);
      },
      transcript: () => ({ userText: '以后统一用中文回复。', assistantText: '' }),
      projectId: () => 'proj_test',
      distill: () => {
        modelCalls += 1;
        return [{ kind: 'preference', title: '用中文回复', content: '默认中文回复', confidence: 0.9 }];
      },
    });
    distill.register();
    expect(distill.enqueue('sess_1', 'run_1')).toBe('skipped');
    await sessionHooks.emit({
      type: 'run:completed',
      sessionId: 'sess_1',
      runId: 'run_1',
      status: 'completed',
    });
    await flush();
    await flush();
    expect(modelCalls).toBe(0);
    expect(written).toHaveLength(0);
    expect(distill.stats()).toEqual({ queued: 0, running: 0, active: 0 });
  });
});
