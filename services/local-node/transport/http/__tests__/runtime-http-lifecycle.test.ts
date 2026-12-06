import { ensureSynaxAgentRegistered } from '../../../modules/agent-runtime/synax/index.js';
import http, { type Server } from 'node:http';
import os from 'node:os';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRun, AgentRunStreamChunk, StreamTurnRequest, ToolCallRecord } from '../../../modules/agent-runtime/contracts.js';
import type { AgentSessionStreamMode } from '../../../infrastructure/runtime/ipc/agent-session-protocol.js';
import { agentRuntimeStore } from '../../../modules/agent-runtime/session-store.js';
import { admitActiveFixtureRun, resetAgentRuntimeFixtures } from '../../../modules/agent-runtime/__tests__/agent-runtime-fixtures.js';
import { runCoordinator } from '../../../modules/agent-runtime/run-coordinator.js';
import { normalizeAgentSessionStatus } from '../../../modules/agent-runtime/session-projection.js';
import { agentRuntimeRoutes } from '../agent-runtime/index.js';
import { sessionLiveBus } from '../../../modules/agent-runtime/session-live-bus.js';
import { interactionService } from '../../../modules/agent-runtime/interaction-service.js';
import { runtimeFacade } from '../../../modules/agent-runtime/sidecar/runtime-facade.js';
import { runtimeJournal } from '../../../modules/agent-runtime/runtime-journal.js';
import { recoverRuntimeSession } from '../../../modules/agent-runtime/runtime-recovery.js';
import {
  forgetSessionEngineRun,
  liveSessionEngineSessions,
  stopSessionEngineWatch,
  trackSessionEngineRun,
} from '../../../modules/agent-runtime/session-engine-lifecycle.js';
import { createPlanArtifact, updatePlanArtifact } from '../../../modules/agent-runtime/plan-artifact-store.js';
import { workStore } from '../../../modules/agent-runtime/work-store.js';
vi.mock('../../../infrastructure/llm-runtime/provider-check.js', () => ({ assertLlmProviderConfigured: vi.fn() }));








interface EngineSubmission {
  sessionId: string;
  requestId: string;
  mode: AgentSessionStreamMode;
  input: StreamTurnRequest;
}

interface EngineSimulation {
  submissions: EngineSubmission[];
  
  started: string[];
  
  signal?: AbortSignal;
  
  failure?: string;
  controllers: Map<string, AbortController>;
  tasks: Map<string, Promise<void>>;
}

const engine: EngineSimulation = {
  submissions: [],
  started: [],
  signal: undefined,
  failure: undefined,
  controllers: new Map(),
  tasks: new Map(),
};

let releaseGate!: () => void;
let gate!: Promise<void>;

let stopAckGate: Promise<void> | undefined;
let confirmStopAck!: () => void;
const realControlCommand = runtimeFacade.controlCommand.bind(runtimeFacade);

const terminalProducerSequences = new Map<string, number>();
let server: Server;
let port: number;

function release(): void {
  releaseGate();
}

function holdStopAcknowledgement(): void {
  stopAckGate = new Promise<void>((resolve) => {
    confirmStopAck = resolve;
  });
}

function abortSignal(signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

async function recordStream(sessionId: string, runId: string, chunks: AgentRunStreamChunk[]): Promise<void> {
  try {
    await runtimeJournal.appendDurable(sessionId, runId, chunks);
  } catch {
    
    
  }
}






async function recordTerminalStream(
  sessionId: string,
  runId: string,
  chunks: AgentRunStreamChunk[],
  state: Parameters<typeof runtimeFacade.appendStreamAuthoritative>[0]["state"],
): Promise<void> {
  try {
    const fence = await runtimeFacade.streamFence(sessionId, runId);
    const sequence = (terminalProducerSequences.get(sessionId) ?? 0) + 1;
    terminalProducerSequences.set(sessionId, sequence);
    const through = await runtimeFacade.appendStreamAuthoritative({
      sessionId,
      runId,
      producerId: `engine-simulation:${process.pid}`,
      producerSequence: sequence,
      ...fence,
      chunks,
      state,
    });
    await runtimeFacade.persistStreamHistory(sessionId, chunks, through, { defer: false });
    runtimeJournal.notifyCommitted(sessionId);
  } catch {
    
  }
}


async function settleSimulatedRun(
  sessionId: string,
  run: AgentRun,
  status: "completed" | "failed" | "interrupted",
  stopReason: string | null,
  stepId?: string,
): Promise<void> {
  const completedAt = new Date().toISOString();
  if (stepId) {
    try {
      agentRuntimeStore.updateRunStep(stepId, { status: 'completed', completedAt });
    } catch {
      
    }
  }
  let finished: AgentRun;
  try {
    finished = agentRuntimeStore.updateRun(run.id, { status, completedAt, stopReason });
    agentRuntimeStore.updateSession(sessionId, {
      status: normalizeAgentSessionStatus(status),
      activeRunId: null,
      ...(status === 'failed' ? { blockedReason: stopReason } : {}),
    });
  } catch {
    finished = { ...run, status, completedAt, stopReason };
  }
  await recordTerminalStream(
    sessionId,
    run.id,
    [
      status === 'completed'
        ? { type: 'run_completed', run: finished }
        : { type: 'run_failed', run: finished, error: stopReason ?? 'Execution failed.' },
      { type: 'done', sessionId, runId: run.id },
    ],
    {
      status,
      activeRunId: run.id,
      pendingResumeToken: null,
      blockedReason: status === 'failed' ? stopReason : null,
      updatedAt: completedAt,
    },
  );
  try {
    await runtimeFacade.finishExecution(sessionId, finished);
  } catch (error) {
    
    
    console.error('[engine-harness] finishExecution failed', error);
  }
  forgetSessionEngineRun(sessionId, run.id, status);
}


async function simulateEngineRun(sessionId: string, accepted: AgentRun): Promise<void> {
  engine.started.push(accepted.id);
  const controller = new AbortController();
  engine.signal = controller.signal;
  engine.controllers.set(accepted.id, controller);
  const running: AgentRun = {
    ...accepted,
    status: 'running',
    metadata: {
      ...accepted.metadata,
      sessionEngine: 'rust',
      engineLoopId: `loop-${accepted.id}`,
    },
  };
  agentRuntimeStore.acceptRunProjection(running);
  agentRuntimeStore.updateSession(sessionId, { status: 'running', activeRunId: accepted.id });
  await runtimeFacade
    .runPatch(sessionId, accepted.id, `engine-loop:${accepted.id}`, {
      metadata: {
        sessionEngine: 'rust',
        engineLoopId: `loop-${accepted.id}`,
      },
    })
    .catch(() => {});
  trackSessionEngineRun(sessionId, accepted.id);
  if (engine.failure !== undefined) {
    await settleSimulatedRun(sessionId, running, 'failed', engine.failure);
    return;
  }
  const now = new Date().toISOString();
  const step = agentRuntimeStore.appendRunStep({
    id: `step-${accepted.id}`,
    runId: accepted.id,
    sessionId,
    index: 1,
    status: 'running',
    model: null,
    startedAt: now,
    completedAt: null,
    finishReason: null,
    metadata: {},
  });
  await recordStream(sessionId, accepted.id, [
    { type: 'run_started', run: running },
    { type: 'step_started', step },
    { type: 'message_delta', runId: accepted.id, stepId: step.id, delta: 'partial output' },
  ]);
  await Promise.race([gate, abortSignal(controller.signal)]);
  const interrupted = controller.signal.aborted;
  const stopReason = controller.signal.reason instanceof Error
    ? controller.signal.reason.message
    : null;
  await settleSimulatedRun(
    sessionId,
    running,
    interrupted ? 'interrupted' : 'completed',
    interrupted ? stopReason ?? 'Execution stopped.' : null,
    step.id,
  );
}

function request(method: string, path: string, body?: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } }, res => {
      let content = ''; res.setEncoding('utf8'); res.on('data', data => content += data);
      res.on('end', () => resolve({ status: res.statusCode!, body: content })); res.on('error', reject);
    });
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  vi.spyOn(runtimeFacade, 'sessionEngineAvailable').mockResolvedValue(true);
  
  vi.spyOn(runtimeFacade, 'sessionStop').mockImplementation(async (input) => {
    const runId = input.loopId.startsWith('loop-') ? input.loopId.slice('loop-'.length) : undefined;
    const controller = runId ? engine.controllers.get(runId) : undefined;
    controller?.abort(new Error('User requested session stop.'));
    const task = runId ? engine.tasks.get(runId) : undefined;
    await Promise.allSettled(task ? [task] : [...engine.tasks.values()]);
    return { ok: true };
  });
  
  
  vi.spyOn(runtimeFacade, 'controlCommand').mockImplementation(async (input) => {
    if (input.operation === 'stop_ack' && stopAckGate) await stopAckGate;
    return realControlCommand(input);
  });
  vi.spyOn(runCoordinator, 'submitAsync').mockImplementation(async (sessionId, input, requestId, mode = 'turn', options) => {
    engine.submissions.push({ sessionId, input, requestId, mode });
    
    
    const { acceptRuntimeRunAuthoritative } = await import('../../../modules/agent-runtime/run-admission.js');
    const accepted = await acceptRuntimeRunAuthoritative(
      sessionId,
      input,
      requestId,
      mode,
      options?.queueItem,
      options?.origin ?? 'agent',
      options?.signal,
      { engine: false, ...(options?.unattended ? { unattended: true } : {}) },
    );
    if (!accepted.reused) {
      const task = simulateEngineRun(sessionId, accepted.run).finally(() => {
        engine.tasks.delete(accepted.run.id);
      });
      engine.tasks.set(accepted.run.id, task);
    }
    return accepted;
  });
  gate = new Promise<void>(resolve => { releaseGate = resolve; });
  stopAckGate = undefined;
  engine.submissions = [];
  engine.started = [];
  engine.signal = undefined;
  engine.failure = undefined;
  engine.controllers.clear();
  engine.tasks.clear();
  terminalProducerSequences.clear();
  server = serve({ fetch: agentRuntimeRoutes.fetch, port: 0, hostname: '127.0.0.1' }) as Server;
  await new Promise<void>(resolve => server.once('listening', resolve));
  port = (server.address() as { port: number }).port;
});
afterEach(async () => {
  release();
  confirmStopAck?.();
  await Promise.allSettled([...engine.tasks.values()]);
  for (const sessionId of liveSessionEngineSessions()) forgetSessionEngineRun(sessionId);
  await runCoordinator.waitForIdle();
  stopSessionEngineWatch();
  server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  vi.restoreAllMocks();
});
async function createSession(profileId = 'explorer'): Promise<string> {
  const response = await request('POST', '/sessions', { projectId: 'http-fixture', profileId, prompt: 'Test', workDir: os.tmpdir() });
  expect(response.status).toBe(201); return JSON.parse(response.body).session.id;
}

describe('actual HTTP observation lifecycle with a simulated session engine', () => {
  it('submits through the execution projection without reloading the archived transcript', async () => {
    const id = await createSession('synax');
    const original = agentRuntimeStore.hydrateSession.bind(agentRuntimeStore);
    const hydrate = vi.spyOn(agentRuntimeStore, 'hydrateSession').mockImplementation((sessionId, refresh, options) => {
      if (!options?.execution) throw new Error('full transcript loaded before run admission');
      return original(sessionId, refresh, options);
    });
    try {
      const response = await request('POST', `/sessions/${id}/runs`, { message: 'Continue', requestId: 'bounded-admission' });
      expect(response.status, response.body).toBe(202);
      expect(hydrate).toHaveBeenCalled();
    } finally { hydrate.mockRestore(); }
  });
  it('opens a cold target session without enumerating every session or hydrating its history', async () => {
    const id = await createSession('synax');
    agentRuntimeStore.reset();
    const all = vi.spyOn(agentRuntimeStore, 'hydrateSessions').mockRejectedValue(new Error('unrelated session index blocked'));
    const history = vi.spyOn(agentRuntimeStore, 'hydrateSession').mockRejectedValue(new Error('full transcript should be lazy'));
    try {
      expect((await request('GET', '/protocol')).status).toBe(200);
      const snapshot = await request('GET', `/sessions/${id}/snapshot`);
      expect(snapshot.status, snapshot.body).toBe(200);
      const detail = await request('GET', `/sessions/${id}`);
      expect(detail.status, detail.body).toBe(200);
      expect(all).not.toHaveBeenCalled();
      expect(history).not.toHaveBeenCalled();
    } finally { all.mockRestore(); history.mockRestore(); }
  });
  it.each(['submit', 'skip', 'cancel'] as const)('accepts %s on a saved form after restart and deduplicates HTTP retries', async (action) => {
    const id = await createSession('synax');
    const run = await admitActiveFixtureRun(id, 'Ask which file');
    const now = new Date().toISOString();
    const step = agentRuntimeStore.appendRunStep({ id: `step-${run.id}`, runId: run.id, sessionId: id,
      index: 1, status: 'running', model: null, startedAt: now, completedAt: null, finishReason: null, metadata: {} });
    const call = agentRuntimeStore.appendToolCall({ id: `call-${run.id}`, sessionId: id, runId: run.id, stepId: step.id,
      modelToolCallId: 'provider-question', toolId: 'human.ask', category: 'task', mutability: 'task', argsHash: '',
      inputSummary: 'Which file?', inputRef: {}, outputSummary: null, outputRef: null, status: 'running',
      permissionDecisionId: null, startedAt: now, endedAt: null, error: null });
    const form = await interactionService.requestAuthoritative({ sessionId: id, runId: run.id, stepId: step.id,
      toolCallId: call.id, kind: 'clarification', request: { title: 'Pick a file',
        questions: [{ id: 'file', type: 'text', label: 'Which file?' }] } });
    await runtimeFacade.stopSessionAuthoritative(id, 'paused', 'App restarted');
    agentRuntimeStore.reset();
    
    release();
    const body = { revision: form.revision, action, ...(action === 'submit' ? { answers: { file: 'README.md' } } : {}) };
    const path = `/sessions/${id}/interactions/${form.id}/reply`;
    const results = await Promise.all([request('POST', path, body), request('POST', path, body)]);
    for (const response of results) {
      expect(response.status, response.body).toBe(200);
      expect(JSON.parse(response.body).interaction).toMatchObject(action === 'cancel'
        ? { status: 'cancelled', response: body }
        : { status: 'answered', response: body, restartRequestId: `interaction-restart:${form.id}`, consumedAt: expect.any(String) });
    }
    await runCoordinator.waitForIdle();
    expect((await request('POST', path, body)).status).toBe(200);
    await runCoordinator.waitForIdle();
    expect(engine.submissions).toHaveLength(action === 'cancel' ? 0 : 1);
    expect(agentRuntimeStore.listRuns(id)).toHaveLength(action === 'cancel' ? 1 : 2);
    expect(agentRuntimeStore.getRun(run.id).status).toBe('interrupted');
    expect(agentRuntimeStore.getSession(id).activeRunId).toBeNull();
    const saved = JSON.parse((await request('GET', `/sessions/${id}/interactions`)).body).interactions;
    expect(saved).toEqual([expect.objectContaining({ id: form.id, response: expect.objectContaining(body),
      ...(action === 'cancel' ? { status: 'cancelled' } : { consumedAt: expect.any(String) }) })]);
    if (action === 'cancel')
      
      expect(JSON.parse((await request('GET', `/sessions/${id}/snapshot`)).body).session)
        .toMatchObject({ status: 'paused', activeRunId: null, pendingResumeToken: null });
    if (action !== 'cancel') {
      const input = engine.submissions[0].input;
      expect(input.message).toContain('Which file?');
      expect(input.message).toContain(action === 'submit' ? 'README.md' : 'Do not treat it as a refusal');
    }
  });

  it('answers a question the restart interrupted instead of healing the session', async () => {
    const id = await createSession('synax');
    const run = await admitActiveFixtureRun(id, 'Ask which file');
    const now = new Date().toISOString();
    const step = agentRuntimeStore.appendRunStep({ id: `step-${run.id}`, runId: run.id, sessionId: id,
      index: 1, status: 'running', model: null, startedAt: now, completedAt: null, finishReason: null, metadata: {} });
    const call = agentRuntimeStore.appendToolCall({ id: `call-${run.id}`, sessionId: id, runId: run.id, stepId: step.id,
      modelToolCallId: 'provider-question', toolId: 'human.ask', category: 'task', mutability: 'task', argsHash: '',
      inputSummary: 'Which file?', inputRef: {}, outputSummary: null, outputRef: null, status: 'running',
      permissionDecisionId: null, startedAt: now, endedAt: null, error: null });
    const form = await interactionService.requestAuthoritative({ sessionId: id, runId: run.id, stepId: step.id,
      toolCallId: call.id, kind: 'clarification', request: { title: 'Pick a file',
        questions: [{ id: 'file', type: 'text', label: 'Which file?' }] } });

    
    await recoverRuntimeSession('next-launch-host', id);
    const parked = JSON.parse((await request('GET', `/sessions/${id}/snapshot`)).body);
    expect(parked.session).toMatchObject({ status: 'waiting_input', activeRunId: null,
      pendingResumeToken: `interaction:${form.id}`, blockedReason: 'Pick a file' });
    expect(parked.run.status).toBe('interrupted');

    const reply = await request('POST', `/sessions/${id}/interactions/${form.id}/reply`,
      { revision: form.revision, action: 'submit', answers: { file: 'README.md' } });
    expect(reply.status, reply.body).toBe(200);
    await vi.waitFor(() => expect(engine.submissions).toHaveLength(1));
    
    expect(engine.submissions[0].mode).toBe('turn');
    expect(engine.submissions[0].input.message).toContain('README.md');
    expect(engine.submissions[0].input.message).toContain('Pick a file');
  });

  it('delivers manual compaction progress, completion and failure on the unified session stream', async () => {
    const id = await createSession();
    let text = '';
    const req = http.get({ hostname: '127.0.0.1', port, path: `/sessions/${id}/stream` }, res => {
      res.setEncoding('utf8');
      res.on('data', data => { text += data; });
    });
    try {
      await vi.waitFor(() => expect(text).toContain('event: snapshot'));
      sessionLiveBus.emit(id, { type: 'context_compaction_started' });
      sessionLiveBus.emit(id, { type: 'context_compacted', stepId: '', originalTokens: 1000, compressedTokens: 200, messageCount: 4 });
      sessionLiveBus.emit(id, { type: 'context_compaction_failed', error: 'Summary timed out' });
      sessionLiveBus.emit(id, { type: 'message_delta', stepId: 'ignored', delta: 'do not duplicate journal events' });
      await vi.waitFor(() => expect(text).toContain('event: context_compaction_failed'));
      expect(text).toContain('event: context_compaction_started');
      expect(text).toContain('"compressedTokens":200');
      expect(text).toContain('Summary timed out');
      expect(text).not.toContain('do not duplicate journal events');
    } finally {
      req.destroy();
      sessionLiveBus.cleanup(id);
    }
  });

  it('delivers an early delegation tool call on the unified session stream', async () => {
    const id = await createSession();
    let text = '';
    const req = http.get({ hostname: '127.0.0.1', port, path: `/sessions/${id}/stream` }, res => {
      res.setEncoding('utf8');
      res.on('data', data => { text += data; });
    });
    try {
      await vi.waitFor(() => expect(text).toContain('event: snapshot'));
      const now = new Date().toISOString();
      const toolCall: ToolCallRecord = {
        id: 'call-delegation', sessionId: id, runId: null, stepId: 'step-live',
        modelToolCallId: null, toolId: 'subagent.delegate', category: 'task', mutability: 'task',
        argsHash: '', inputSummary: 'Inspect the repository', inputRef: { prompt: 'Inspect the repository' },
        outputSummary: null, outputRef: null, status: 'running', permissionDecisionId: null,
        startedAt: now, endedAt: null, error: null,
      };
      sessionLiveBus.emit(id, { type: 'tool_call', stepId: 'step-live', toolCall });
      await vi.waitFor(() => expect(text).toContain('event: tool_call'));
      expect(text).toContain('"id":"call-delegation"');
      expect(text).toContain('"toolId":"subagent.delegate"');
    } finally {
      req.destroy();
      sessionLiveBus.cleanup(id);
    }
  });

  it('delivers merge projections on both the unified and desktop auxiliary stream and releases subscriptions', async () => {
    const id = await createSession();
    for (const suffix of ['', '?auxiliary=1']) {
      let text = '';
      const baseline = sessionLiveBus.diagnostics().listeners;
      const req = http.get({ hostname: '127.0.0.1', port, path: `/sessions/${id}/stream${suffix}` }, res => {
        res.setEncoding('utf8'); res.on('data', data => { text += data; });
      });
      try {
        await vi.waitFor(() => expect(sessionLiveBus.diagnostics().listeners).toBe(baseline + 1));
        sessionLiveBus.emit(id, { type: 'conversation_git_state', taskId: 'merge', taskRevision: 2, mrVersion: 3,
          status: 'conflicted', eventSeq: 1, changedFileIds: ['f1'], changedFiles: [{ id: 'f1', path: 'app.ts', status: 'M', conflicted: false }] });
        await vi.waitFor(() => expect(text).toContain('event: conversation_git_state'));
        expect(text).toContain('"changedFileIds":["f1"]');
        expect(text).not.toContain('"content"');
      } finally { req.destroy(); }
      await vi.waitFor(() => expect(sessionLiveBus.diagnostics().listeners).toBe(baseline));
    }
    sessionLiveBus.cleanup(id);
  });

  it('keeps the public session running while shutdown is pending and refuses policy changes', async () => {
    const id = await createSession('synax');
    await request('POST', `/sessions/${id}/runs`, { message: 'Run', requestId: 'stopping-policy' });
    await vi.waitFor(() => expect(engine.signal).toBeDefined());
    holdStopAcknowledgement();
    const stopping = request('POST', `/sessions/${id}/cancel`);
    try {
      await vi.waitFor(async () => {
        
        expect(runCoordinator.isStopping(id)).toBe(true);
        const state = JSON.parse((await request('GET', `/sessions/${id}/snapshot`)).body);
        expect(state.session.status).toBe('running');
      });
      expect((await request('PATCH', `/sessions/${id}/mode`, { mode: 'plan' })).status).toBe(400);
      expect((await request('PATCH', `/sessions/${id}/permissions`, { permissionTier: 'unrestricted' })).status).toBe(409);
      expect((await request('POST', `/sessions/${id}/interactions/pending/reply`, { revision: 1, action: 'submit', answers: {} })).status).toBe(409);
    } finally { confirmStopAck(); release(); await stopping; }
    const stopped = JSON.parse((await request('GET', `/sessions/${id}/snapshot`)).body);
    
    expect(stopped.session.status).toBe('paused');
    expect(stopped.run.status).toBe('interrupted');
    expect(stopped.session.activeRunId).toBeNull();
    expect(stopped.session.sessionMetadata.runtimeControl).toBeNull();
  });

  it('resumes a user-stopped session with the no-message continue the play key sends', async () => {
    const id = await createSession('synax');
    await request('POST', `/sessions/${id}/runs`, { message: 'Run', requestId: 'stop-then-resume' });
    await vi.waitFor(() => expect(engine.submissions).toHaveLength(1));
    const stop = await request('POST', `/sessions/${id}/cancel`);
    expect(stop.status, stop.body).toBe(200);
    expect(JSON.parse(stop.body).status).toBe('paused');
    await runCoordinator.waitForIdle();
    
    const resume = await request('POST', `/sessions/${id}/runs`, {
      requestId: 'one-click-resume',
      mode: 'continue',
    });
    expect(resume.status, resume.body).toBe(202);
    await vi.waitFor(() => expect(engine.submissions).toHaveLength(2));
    expect(engine.submissions[1].mode).toBe('continue');
    release(); await runCoordinator.waitForIdle();
  });

  it('accepts the same no-message continue after a run failed', async () => {
    const id = await createSession('synax');
    engine.failure = 'provider disconnected';
    const failed = await request('POST', `/sessions/${id}/runs`, { message: 'Run', requestId: 'failing-run' });
    expect(failed.status, failed.body).toBe(202);
    await vi.waitFor(() => expect(agentRuntimeStore.getSession(id).status).toBe('failed'));
    expect(agentRuntimeStore.getSession(id).blockedReason).toContain('provider disconnected');
    
    const resume = await request('POST', `/sessions/${id}/runs`, { requestId: 'failed-resume', mode: 'continue' });
    expect(resume.status, resume.body).toBe(202);
    await runCoordinator.waitForIdle();
  });

  it('continues a resting goal with the message-less continue the play key sends', async () => {
    const id = await createSession('synax');
    
    const plan = createPlanArtifact({ sessionId: id, status: 'approved', plan: {
      title: 'Ship the fix', objective: 'Ship the fix',
      steps: [{ id: 'step-1', title: 'Fix', description: 'Fix it.', dependsOn: [], expectedFiles: [] }],
      acceptanceCriteria: ['Tests pass'], humanAcceptanceCriteria: [], assumptions: [], risks: [],
    } });
    updatePlanArtifact(id, plan.revision, { executionId: 'goalexec-1' });
    const work = workStore.create(id, 'Ship the fix');
    agentRuntimeStore.updateSessionMetadata(id, { mode: 'goal', goal: { objective: 'Ship the fix', status: 'executing' } });
    const now = new Date().toISOString();
    agentRuntimeStore.appendRun({ id: 'resting-goal-run', sessionId: id, status: 'completed', startedAt: now,
      completedAt: now, triggerMessageId: null, currentStep: 1, stopReason: 'stop', model: null,
      metadata: { workId: work.id, goalExecutionId: 'goalexec-1' } });
    agentRuntimeStore.updateSession(id, { status: 'completed', activeRunId: null, completedAt: now });
    const resume = await request('POST', `/sessions/${id}/runs`, { requestId: 'goal-play', mode: 'continue' });
    expect(resume.status, resume.body).toBe(202);
    const accepted = JSON.parse(resume.body).run as { id: string };
    const runtime = agentRuntimeStore.getRun(accepted.id).metadata.runtime as {
      input: { message?: string; messageSource?: string };
    };
    
    expect(runtime.input.message).toMatch(/^Continue the goal \(round 1 of 20\)/);
    expect(runtime.input.messageSource).toBe('system_injection');
    release(); await runCoordinator.waitForIdle();
  });

  it('still refuses a message-less continue on a completed session with nothing to continue', async () => {
    const id = await createSession('synax');
    const now = new Date().toISOString();
    agentRuntimeStore.appendRun({ id: 'finished-chat-run', sessionId: id, status: 'completed', startedAt: now,
      completedAt: now, triggerMessageId: null, currentStep: 1, stopReason: 'stop', model: null, metadata: {} });
    agentRuntimeStore.updateSession(id, { status: 'completed', activeRunId: null, completedAt: now });
    const resume = await request('POST', `/sessions/${id}/runs`, { requestId: 'chat-play', mode: 'continue' });
    expect(resume.status).toBe(400);
    expect(JSON.parse(resume.body).error).toContain('Completed sessions require a new message to continue.');
  });

  it('continues work after the TCP observer disconnects and replays output on reconnect', async () => {
    const id = await createSession();
    const response = await request('POST', `/sessions/${id}/runs`, { message: 'Run', requestId: 'tcp-run' });
    expect(response.status).toBe(202);
    const runId = JSON.parse(response.body).run.id as string;
    const cursor = await new Promise<number>((resolve, reject) => {
      const req = http.get({ hostname: '127.0.0.1', port, path: `/sessions/${id}/runs/${runId}/stream` }, res => {
        res.setEncoding('utf8'); let text = '';
        res.on('data', data => {
          text += data;
          const frames = text.split('\n\n');
          text = frames.pop() ?? '';
          const started = frames.find(frame => {
            const data = /^data: (.+)$/m.exec(frame)?.[1];
            return data && data !== '[DONE]' && JSON.parse(data).type === 'run_started';
          });
          if (!started) return;
          const sequence = Number(/^id: (\d+)$/m.exec(started)?.[1]);
          if (!Number.isSafeInteger(sequence)) return reject(new Error('run_started lacks an event ID'));
          req.once('close', () => resolve(sequence)); res.destroy(); req.destroy();
        });
      });
      req.on('error', error => { if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error); });
    });
    expect(engine.signal?.aborted).toBe(false);
    await vi.waitFor(async () => {
      const snapshot = JSON.parse((await request('GET', `/sessions/${id}/snapshot`)).body);
      expect(snapshot.liveChunks.some((chunk: { delta?: string }) => chunk.delta === 'partial output')).toBe(true);
    });
    release(); await runCoordinator.waitForIdle();
    const replay = await request('GET', `/sessions/${id}/runs/${runId}/stream?after=${cursor}`);
    expect(replay.body).not.toContain('"type":"run_started"');
    expect(replay.body).toContain('partial output'); expect(replay.body).toContain('[DONE]');
    expect(agentRuntimeStore.getRun(runId).status).toBe('completed');
    expect(engine.started).toHaveLength(1);
  });

  it('deduplicates two concurrent HTTP submissions and stops only on explicit control', async () => {
    const id = await createSession();
    const [a, b] = await Promise.all([1, 2].map(() => request('POST', `/sessions/${id}/runs`, { message: 'Run', requestId: 'duplicate' })));
    expect(a.status, a.body).toBe(202); expect(b.status, b.body).toBe(202);
    expect(JSON.parse(a.body).run.id).toBe(JSON.parse(b.body).run.id);
    
    await vi.waitFor(() => expect(engine.started).toHaveLength(1));
    const repeated = await request('POST', `/sessions/${id}/runs`, { message: 'Run', requestId: 'duplicate' });
    expect(repeated.status, repeated.body).toBe(202);
    expect(JSON.parse(repeated.body).run.id).toBe(JSON.parse(a.body).run.id);
    const conflict = await request('POST', `/sessions/${id}/runs`, { message: 'Different', requestId: 'duplicate' });
    expect(conflict.status, conflict.body).toBe(409);
    expect(engine.started).toHaveLength(1);
    await vi.waitFor(async () => {
      const snapshot = JSON.parse((await request('GET', `/sessions/${id}/snapshot`)).body);
      expect(snapshot.liveChunks.some((chunk: { delta?: string }) => chunk.delta === 'partial output')).toBe(true);
    });
    const stop = await request('POST', `/sessions/${id}/cancel`);
    expect(stop.status).toBe(200); expect(engine.signal?.aborted).toBe(true);
    expect(runCoordinator.isActive(id)).toBe(false);
    const saved = await request('GET', `/sessions/${id}/messages`);
    expect(saved.status, saved.body).toBe(200);
    const messages = JSON.parse(saved.body).items as Array<{ content: string; metadata?: { partial?: boolean } }>;
    expect(messages.filter(message => message.metadata?.partial).map(message => message.content)).toEqual(['partial output']);
  });
});
