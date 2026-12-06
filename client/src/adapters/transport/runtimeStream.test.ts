import { describe, expect, it } from 'vitest'
import { RuntimeStreamProjector, type RuntimeSnapshot, type RuntimeStreamRecord } from './runtimeStream'
import type { AgentSession, AgentRunStep, AgentRun, AgentRuntimeMessage, PermissionDecision } from './agentRuntime'
const session = { id: 'session', status: 'running', activeRunId: 'run', pendingResumeToken: null, blockedReason: null, updatedAt: '' } as AgentSession
const step = { id: 'step', runId: 'run', sessionId: 'session', index: 1, status: 'running' } as AgentRunStep
const snapshot = { session, run: null, cursor: 10, liveChunks: [{ type: 'step_started', step },
  { type: 'message_delta', stepId: 'step', delta: 'partial', outputTokens: 1 },
  { type: 'thought_delta', stepId: 'step', delta: 'thought', thinkingTokens: 2 }], completedStepIds: [] } satisfies RuntimeSnapshot
const record: RuntimeStreamRecord = { sequence: 11, sessionId: 'session', runId: 'run', state: session,
  chunk: { type: 'message_delta', stepId: 'step', delta: ' rest', outputTokens: 3 } }

describe('runtime stream projection', () => {
  it('delivers settled goal timing with a waiting transition and clears it on delete', () => {
    const projector = new RuntimeStreamProjector();
    const running = { elapsedMs: 60_000, runningSinceMs: 100_000, runId: 'run' };
    expect(projector.snapshot({ ...snapshot, session: { ...session, sessionMetadata: { goalTiming: running } } }))
      .toContainEqual({ type: 'goal_timing_changed', sessionId: 'session', timing: running });
    const timing = { elapsedMs: 90_000, runningSinceMs: null, runId: null };
    const waiting = { ...record.state, status: 'waiting_permission' } as const;
    expect(projector.record({ ...record, state: waiting, chunk: { type: 'permission_requested', goalTiming: timing } }))
      .toContainEqual({ type: 'goal_timing_changed', sessionId: 'session', timing });
    expect(projector.record({ ...record, sequence: 12, state: waiting, chunk: { type: 'session_updated', goalTiming: null } }))
      .toContainEqual({ type: 'goal_timing_changed', sessionId: 'session', timing: null });
  });
  it('delivers full messages and permission updates directly, including a terminal answer', () => {
    const projector = new RuntimeStreamProjector();
    projector.snapshot(snapshot);
    const message = { id: 'answer', sessionId: 'session', runId: 'run', stepId: 'step', role: 'assistant',
      content: 'long answer '.repeat(2000), metadata: { source: 'assistant' }, createdAt: '' } as AgentRuntimeMessage;
    expect(projector.record({ ...record, chunk: { type: 'message', message } }))
      .toEqual([{ type: 'message', message }]);
    const permission = { id: 'permission', sessionId: 'session', runId: 'run', resolvedAt: 'now' } as PermissionDecision;
    expect(projector.record({ ...record, sequence: 12, chunk: { type: 'permission_resolved', permission } }))
      .toContainEqual({ type: 'permission_updated', permission });
    expect(projector.record({ ...record, sequence: 13, state: { ...session, status: 'completed', activeRunId: null },
      chunk: { type: 'run_completed', message } })).toContainEqual({ type: 'message', message });
  });

  it('does not apply messages from another session or a superseded run', () => {
    const projector = new RuntimeStreamProjector();
    projector.snapshot(snapshot);
    const message = { id: 'answer', sessionId: 'other-session', runId: 'run' } as AgentRuntimeMessage;
    expect(projector.record({ ...record, chunk: { type: 'message', message } })).toEqual([]);
    expect(projector.record({ ...record, sequence: 12, state: { ...session, activeRunId: 'new-run' },
      chunk: { type: 'message', message: { ...message, sessionId: 'session' } } }) )
      .not.toContainEqual(expect.objectContaining({ type: 'message' }));
  });
  it('delivers a finalized step’s context measurement only for its active run', () => {
    const projector = new RuntimeStreamProjector();
    projector.snapshot(snapshot);
    const measuredAt = '2026-11-23T13:41:00.752Z';
    const contextUsage = {
      version: 1 as const, source: 'provider' as const, stepId: step.id,
      total: 31_500, limit: 1_000_000, measuredAt,
      composition: { version: 2 as const, total: 31_500, messages: 31_500, tools: 0, mcp: 0, skills: 0, system: 0, measuredAt },
    };
    const chunk = { type: 'step_completed', step, contextUsage };
    expect(projector.record({ ...record, chunk })).toContainEqual(expect.objectContaining({
      type: 'runtime_state', patch: expect.objectContaining({ sessionMetadata: { contextUsage } }),
    }));
    expect(projector.record({ ...record, sequence: 12, state: { ...session, activeRunId: 'new-run' }, chunk }))
      .toContainEqual(expect.objectContaining({ patch: expect.not.objectContaining({ sessionMetadata: expect.anything() }) }));
  });
  it('preserves the authoritative run from snapshots and terminal records', () => {
    const projector = new RuntimeStreamProjector();
    const run = { id: 'run', sessionId: 'session', status: 'running', metadata: {} } as AgentRun;
    expect(projector.snapshot({ ...snapshot, run })[0]).toMatchObject({ run });
    const finished = { ...run, status: 'completed' as const, triggerMessageId: 'user-1' };
    expect(projector.record({ ...record,
      state: { ...session, status: 'completed', activeRunId: null },
      chunk: { type: 'run_finished', run: finished },
    })).toEqual([expect.objectContaining({ type: 'runtime_state', run: finished })]);
  });
  it('preserves cumulative thinking telemetry and deduplicates repeated records', () => {
    const projector = new RuntimeStreamProjector();
    projector.snapshot(snapshot);
    const thought = { ...record, chunk: { type: 'thought_delta', stepId: 'step', delta: ' more thought', thinkingTokens: 12 } };
    expect(projector.record(thought)).toEqual([{ type: 'thought_delta', stepId: 'step', delta: ' more thought', thinkingTokens: 12 }]);
    expect(projector.record(thought)).toEqual([]);
  });
  it('refreshes a queue on Rust admission consumption even when the session has no active run', () => {
    const projector = new RuntimeStreamProjector();
    projector.snapshot({ ...snapshot, session: { ...session, status: 'completed', activeRunId: null }, liveChunks: [] });
    const event = { ...record, runId: '', state: { ...session, status: 'completed' as const, activeRunId: null }, chunk: { type: 'input_queue_changed', queueRevision: 3 } };
    expect(projector.record(event)).toEqual([{ type: 'input_queue_changed', sessionId: 'session', queueRevision: 3 }]);
    expect(projector.record(event)).toEqual([]);
  });
  it('reconciles an empty queue on reconnect even when consumption is already behind the snapshot cursor', () => {
    const projector = new RuntimeStreamProjector();
    const events = projector.snapshot({ ...snapshot, cursor: 12, queuedInputs: [], queueRevision: 3 });
    expect(events).toContainEqual({ type: 'input_queue_changed', sessionId: 'session', queueRevision: 3 });
    expect(projector.record({ ...record, chunk: { type: 'input_queue_changed', queueRevision: 3 } })).toEqual([]);
  });
  it('ends live output from a committed Rust finish command and ignores receipt replay', () => {
    const projector = new RuntimeStreamProjector();
    projector.snapshot(snapshot);
    const finished: RuntimeStreamRecord = { ...record, chunk: { type: 'run_finished', runId: 'run' },
      state: { ...session, status: 'failed', activeRunId: null, pendingResumeToken: null, blockedReason: 'provider disconnected', updatedAt: '2026-10-16T07:00:00Z' } };
    expect(projector.record(finished)).toEqual([expect.objectContaining({ type: 'runtime_state', reset: true, refresh: true,
      patch: expect.objectContaining({ status: 'failed', activeRunId: null, blockedReason: 'provider disconnected' }) })]);
    expect(projector.record(finished)).toEqual([]);
  });
  it('hydrates partial output on reconnect, then deduplicates cursor replay', () => {
    const projector = new RuntimeStreamProjector()
    expect(projector.snapshot(snapshot)).toEqual([expect.objectContaining({
      type: 'runtime_snapshot',
      sessionId: 'session',
      liveChunks: snapshot.liveChunks,
    })])
    expect(projector.record(record)).toEqual([{ type: 'message_delta', stepId: 'step', delta: ' rest', outputTokens: 3 }])
    expect(projector.record(record)).toEqual([])
  })
  it('does not reopen a finished session from a delayed run-start event', () => {
    const projector = new RuntimeStreamProjector()
    projector.snapshot(snapshot)
    const output = projector.record({ ...record, state: { ...session, status: 'completed', activeRunId: null },
      chunk: { type: 'step_started', step } })
    expect(output).toEqual([expect.objectContaining({ type: 'runtime_state', reset: true, patch: expect.objectContaining({ status: 'completed' }) })])
  })
  it('does not apply output from an older execution to the new active Run', () => {
    const projector = new RuntimeStreamProjector()
    projector.snapshot(snapshot)
    const output = projector.record({ ...record, state: { ...session, activeRunId: 'new-run' } })
    expect(output.some(event => event.type === 'message_delta')).toBe(false)
  })

  it('projects tool-call chunks locally without requesting a detail refresh', () => {
    const projector = new RuntimeStreamProjector()
    projector.snapshot(snapshot)
    const toolCall = { id: 'call', sessionId: 'session', runId: 'run', stepId: 'step', toolId: 'edit_file', category: 'write', mutability: 'write', inputSummary: 'x', outputSummary: null, status: 'running', startedAt: '', endedAt: null, error: null } as never
    const output = projector.record({ ...record, chunk: { type: 'tool_call', stepId: 'step', toolCall } })
    
    expect(output).toEqual([{ type: 'tool_call', stepId: 'step', toolCall }])
  })

  it('carries the full step object on step_started events', () => {
    const projector = new RuntimeStreamProjector()
    projector.snapshot({ ...snapshot, liveChunks: [] })
    const output = projector.record({ ...record, chunk: { type: 'step_started', step } })
    expect(output).toEqual([{ type: 'step_started', stepId: 'step', stepIndex: 1, step, fromStart: true }])
  })

  it('marks a step replayed from its first record so consumers restart instead of appending', () => {
    
    const projector = new RuntimeStreamProjector()
    const output = projector.record({ ...record, sequence: 1, chunk: { type: 'step_started', step } })
    expect(output).toContainEqual(expect.objectContaining({ type: 'step_started', stepId: 'step', fromStart: true }))
  })

  it('does not mark a step the durable snapshot already hydrated', () => {
    const projector = new RuntimeStreamProjector()
    projector.snapshot(snapshot)
    const output = projector.record({ ...record, chunk: { type: 'step_started', step } })
    expect(output).toEqual([{ type: 'step_started', stepId: 'step', stepIndex: 1, step }])
  })

  it('skips steps a snapshot settled when a fresh reader replays the run from the start', () => {
    const projector = new RuntimeStreamProjector()
    projector.seedCompletedSteps(['done'])
    const done = { ...step, id: 'done' }
    const live = (events: { type: string }[]) => events.filter(event => event.type !== 'runtime_state')
    expect(live(projector.record({ ...record, sequence: 1, chunk: { type: 'step_started', step: done } }))).toEqual([])
    expect(live(projector.record({ ...record, sequence: 2, chunk: { type: 'message_delta', stepId: 'done', delta: 'old' } }))).toEqual([])
  })

  it('still refreshes when the session state key changes (permissions, run transitions)', () => {
    const projector = new RuntimeStreamProjector()
    projector.snapshot(snapshot)
    const output = projector.record({ ...record, state: { ...session, status: 'waiting_permission' },
      chunk: { type: 'tool_call', stepId: 'step', toolCall: { id: 'call' } as never } })
    const stateEvent = output.find(event => event.type === 'runtime_state')
    expect(stateEvent).toMatchObject({ refresh: true, patch: { status: 'waiting_permission' } })
  })
})

describe('tool records outside the painted step', () => {
  it('delivers a call whose step is not the one being read, and one with no step at all', () => {
    const projector = new RuntimeStreamProjector();
    projector.snapshot(snapshot);
    const toolCall = { id: 'tc', sessionId: 'session', runId: 'run', stepId: 'other', toolId: 'bash', status: 'running' } as never;
    expect(projector.record({ ...record, chunk: { type: 'tool_call', stepId: 'other', toolCall } }))
      .toEqual([{ type: 'tool_call', stepId: 'other', toolCall }]);
    expect(projector.record({ ...record, sequence: 12, chunk: { type: 'tool_call', toolCall } }))
      .toEqual([{ type: 'tool_call', stepId: 'step', toolCall }]);
  });
});
