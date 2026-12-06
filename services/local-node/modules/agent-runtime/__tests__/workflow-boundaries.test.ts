import { beforeEach, describe, expect, it } from 'vitest';
import { agentSessionRuntime } from '../session-runtime.js';
import { agentRuntimeStore as store } from '../session-store.js';
import { toolRegistry } from '../tool-registry.js';
import { workRuntime } from '../work-runtime.js';
import { workStore } from '../work-store.js';
import { TaskStore } from '../tools/task-tools.js';
import { buildLoopStepNote, buildTaskProgressReminder } from '../loop-prompt.js';
import { ensureSynaxAgentRegistered } from '../synax/index.js';
import { resolveSessionCapabilities } from '../session-capabilities.js';
import { createPlanArtifact } from '../plan-artifact-store.js';
import { controlToolError } from '../control-policy.js';
import { resetAgentRuntimeFixtures, admitActiveFixtureRun } from './agent-runtime-fixtures.js';

beforeEach(async () => { await resetAgentRuntimeFixtures(); ensureSynaxAgentRegistered(); });
function session(mode: 'chat' | 'plan' | 'goal') {
  return agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'synax', prompt: 'Bounded request', sessionMetadata: { mode } });
}
async function active(mode: 'chat' | 'plan' | 'goal') {
  const s = session(mode);
  const now = new Date().toISOString();
  const run = await admitActiveFixtureRun(s.id);
  store.updateSession(s.id, { status: 'running', activeRunId: run.id });
  workRuntime.attach(s.id, run);
  store.appendRunStep({ id: `step-${s.id}`, sessionId: s.id, runId: run.id, index: 1, status: 'running', startedAt: now, completedAt: null, model: null, finishReason: null, metadata: {} });
  return { s, input: { sessionId: s.id, runId: run.id, stepId: `step-${s.id}`, toolCallId: '', toolId: 'runtime.final', category: 'task' as const, mutability: 'task' as const, args: {} } };
}

describe('workflow boundaries', () => {
  it.each(['chat', 'plan'] as const)('%s does not mount goal controls or receipts, including capability listings', async mode => {
    const s = session(mode);
    for (const includeGated of [false, true]) {
      const ids = toolRegistry.listForSession(s.id, { includeGated }).map(t => t.id);
      expect(ids).not.toContain('work.checkpoint');
      expect(ids).not.toContain('goal.finish');
      expect(ids).not.toContain('verification.run');
      expect(ids).toContain('context.read');
      expect(ids).toContain('human.ask');
      expect(ids).toContain('task.update');
    }
    expect(resolveSessionCapabilities(s.id).tools.available.map(t => t.id)).not.toContain('verification.run');
    expect(toolRegistry.listForSession(s.id, { includeGated: true }).map(t => t.id)).not.toContain('goal.update');
    for (const id of ['goal.update']) {
      const result = await toolRegistry.execute(s.id, id, {});
      expect(result.record.error).toMatch(/goal mode/i);
    }
  });
  it('chat mounts planning controls without hiding write tools', () => {
    const s = session('chat');
    expect(toolRegistry.listForSession(s.id).map(t => t.id)).toContain('plan.propose');
    expect(toolRegistry.listForSession(s.id).map(t => t.id)).not.toContain('plan.execute');
    createPlanArtifact({ sessionId: s.id, plan: { title: 'Saved plan', objective: 'Execute the saved plan', steps: [{ id: 'step-1', title: 'Inspect', description: 'Inspect the workspace.', dependsOn: [], expectedFiles: [] }], acceptanceCriteria: ['Workspace inspected'], humanAcceptanceCriteria: [], assumptions: [], risks: [] }, status: 'saved' });
    const ids = toolRegistry.listForSession(s.id).map(t => t.id);
    expect(ids).toContain('plan.execute');
    expect(ids).toContain('bash');
    expect(ids).toContain('file.write');
  });
  it('plan mounts proposal controls alongside workspace execution', () => {
    const s = session('plan');
    const ids = toolRegistry.listForSession(s.id, { includeGated: true }).map(t => t.id);
    expect(ids).toContain('plan.propose');
    expect(ids).toContain('plan.execute');
    expect(ids).toContain('file.read');
    expect(ids).toContain('file.write');
    expect(ids).toContain('bash');
  });
  it('goal mounts its one control tool and none of the retired acceptance tools', () => {
    const s = session('goal');
    const ids = toolRegistry.listForSession(s.id, { includeGated: true }).map(t => t.id);
    expect(ids).toContain('goal.update');
    expect(ids).not.toContain('goal.finish');
    expect(ids).not.toContain('work.checkpoint');
    expect(ids).not.toContain('verification.run');
  });
  it.each(['chat', 'plan'] as const)('%s reminders do not request goal control tools', async mode => {
    const { s } = await active(mode);
    expect(workRuntime.prompt(s.id)).not.toMatch(/goal\.update/);
    expect(buildLoopStepNote({ stepIndex: 50, maxSteps: 50, converging: true, mode })).not.toMatch(/goal\.update/);
  });
  it('reconciles the task list once, and only when the round recorded progress', () => {
    const injected = buildTaskProgressReminder({ progress: true, alreadyInjected: false });
    expect(injected).toMatch(/task_update/);
    
    expect(buildTaskProgressReminder({ progress: false, alreadyInjected: false })).toBeNull();
    
    expect(buildTaskProgressReminder({ progress: true, alreadyInjected: true })).toBeNull();
  });
  it('does not ask for task reconciliation twice in the same round', async () => {
    const { s, input } = await active('chat');
    const run = store.getRun(input.runId);
    
    expect(
      buildTaskProgressReminder({
        progress: store.listEvents(s.id).some(
          e => e.type === 'task_state_updated' && e.timestamp >= run.startedAt,
        ),
        alreadyInjected: false,
      }),
    ).toBeNull();

    
    const tasks = new TaskStore();
    tasks.create('Tracked work', 'pending');
    tasks.persist(s.id);
    const progress = store.listEvents(s.id).some(
      e => e.type === 'task_state_updated' && e.timestamp >= run.startedAt,
    );
    expect(progress).toBe(true);
    expect(buildTaskProgressReminder({ progress, alreadyInjected: false })).toMatch(/task_update/);

    
    store.updateRunStep(input.stepId, {
      metadata: { ...store.getRunStep(input.stepId).metadata, taskProgressReminderStepId: input.stepId },
    });
    const laterStepId = `step-later-${s.id}`;
    store.appendRunStep({
      id: laterStepId, sessionId: s.id, runId: run.id, index: 2, status: 'running',
      startedAt: new Date().toISOString(), completedAt: null, model: null, finishReason: null, metadata: {},
    });
    const alreadyInjected = store
      .listRunSteps(run.id)
      .some(step => step.id !== laterStepId && typeof step.metadata.taskProgressReminderStepId === 'string');
    expect(alreadyInjected).toBe(true);
    expect(buildTaskProgressReminder({ progress, alreadyInjected })).toBeNull();
  });
  it('switching workflow reopens the turn without discarding context or accepting the goal', async () => {
    const { s, input } = await active('chat');
    const work = workStore.current(s.id)!;
    work.checkpoint = { throughStepId: input.stepId, summary: 'Retained memory', createdAt: new Date().toISOString() };
    workStore.save(work);
    workStore.save({ ...work, status: 'completed', result: 'Chat response' });
    store.updateSessionMetadata(s.id, { mode: 'goal' });
    workRuntime.onModeChanged(s.id, 'chat');
    expect(workStore.current(s.id)).toMatchObject({ status: 'active', result: null, checkpoint: { summary: 'Retained memory' } });
  });
  it('plan mode does not gate writes or execution', () => {
    const s = session('plan');
    for (const id of ['file.write', 'file.delete', 'bash', 'run', 'python.run']) {
      expect(controlToolError(store.getSession(s.id), { id }), id).toBeNull();
    }
    
    expect(controlToolError(store.getSession(s.id), { id: 'goal.update' })).toMatch(/goal mode/i);
  });
  it('children inherit the root workflow even with stale local metadata', () => {
    const parent = session('chat');
    const child = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', parentSessionId: parent.id, prompt: 'Subtask', sessionMetadata: { mode: 'goal' } });
    const ids = toolRegistry.listForSession(child.id, { includeGated: true }).map(t => t.id);
    expect(ids).not.toContain('work.checkpoint');
    expect(ids).not.toContain('verification.run');
  });
});
