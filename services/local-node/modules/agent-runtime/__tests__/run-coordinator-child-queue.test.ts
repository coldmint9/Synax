import { afterEach, describe, expect, it, vi } from 'vitest';
import { inputQueueRuntime } from '../input-queue-runtime.js';
import { agentRuntimeStore } from '../session-store.js';
import { RunCoordinator } from '../run-coordinator.js';


function childSession(patch: Record<string, unknown> = {}) {
  return {
    id: 'child-1',
    parentSessionId: 'parent-1',
    status: 'running',
    activeRunId: 'run-1',
    sessionMetadata: {},
    ...patch,
  } as never;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('coordinator queue dispatch for a delegated child', () => {
  it("hands the queue to the child's supervisor instead of submitting a run", async () => {
    const coordinator = new RunCoordinator();
    const submit = vi.spyOn(coordinator, 'submitAsync').mockResolvedValue({ run: {} as never, reused: false });
    const supervised = vi.fn().mockResolvedValue(true);
    coordinator.attachChildQueueDispatcher(supervised);
    const snapshot = vi.spyOn(inputQueueRuntime, 'snapshot');
    vi.spyOn(agentRuntimeStore, 'getSession').mockReturnValue(childSession());

    expect(await coordinator.dispatchQueuedInput('child-1')).toBe(true);
    expect(supervised).toHaveBeenCalledWith('child-1');
    
    expect(submit).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('reports that nothing dispatched when the supervisor took no turn', async () => {
    const coordinator = new RunCoordinator();
    const submit = vi.spyOn(coordinator, 'submitAsync').mockResolvedValue({ run: {} as never, reused: false });
    coordinator.attachChildQueueDispatcher(vi.fn().mockResolvedValue(false));
    vi.spyOn(agentRuntimeStore, 'getSession').mockReturnValue(childSession());

    expect(await coordinator.dispatchQueuedInput('child-1')).toBe(false);
    expect(submit).not.toHaveBeenCalled();
  });
});
