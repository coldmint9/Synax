import { beforeAll, expect, it } from 'vitest';
import { Hono } from 'hono';
import { memoryRoutes } from '../../../transport/http/memory.js';
import { DATA_ROOT } from '../../../infrastructure/runtime/env.js';
import { MemoryFlowLedger } from '../../flow/memory-ledger.js';
import { setFlowContextLedger } from '../../flow/channel-context-contributor.js';
import { resetAgentRuntimeFixtures, executorInput } from './agent-runtime-fixtures.js';
import { agentSessionRuntime } from '../session-runtime.js';
import { buildNativeStepContext } from '../native-step-context.js';

beforeAll(async () => {
  await resetAgentRuntimeFixtures();
  
  
  const session = agentSessionRuntime.create({ ...executorInput, workDir: DATA_ROOT });
  await buildNativeStepContext(session.id, {}, '初始化运行时', 0);
}, 60_000);

it('reads published background for the actual workspace on the opening step and sees edits on the next run', async () => {
  const app = new Hono().route('/api/memory', memoryRoutes);
  const ledger = new MemoryFlowLedger();
  const channelId = 'background-direct';
  await ledger.createChannel({
    channel: { id: channelId, projectId: 'A', kind: 'direct', name: '项目对话', memberCap: 1 },
    members: [{ agentId: 'planner', name: '计划员', role: '协作', hue: 0, joinedSeq: 0 }],
  });
  setFlowContextLedger(ledger);
  const publish = (change: unknown) => app.request('/api/memory/background/B/changes', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
  });
  const content = { title: '灯塔术语', gist: '阶段代号为蓝灯', body: '正式正文仅在按需读取时提供。' };
  const created = await publish({ kind: 'create', content });
  expect(created.status).toBe(200);
  const { entry } = await created.json();
  const session = (role: 'member' | 'executor', projectId: string) => agentSessionRuntime.create({
    ...executorInput, projectId, workDir: DATA_ROOT,
    sessionMetadata: { flow: { channelId, channelKind: 'direct', agentId: 'planner', role } },
  });
  const member = session('member', 'B');
  const executor = session('executor', 'B');
  const unrelated = session('member', 'A');
  const step = (sessionId: string, run: string, index = 0) =>
    buildNativeStepContext(sessionId, {}, '本项目的阶段代号是什么？', index, { id: run, metadata: {} });

  for (const [current, run] of [[member, 'member'], [executor, 'executor']] as const) {
    const ctx = await step(current.id, run);
    const tools = ctx.tools.map(tool => tool.runtimeName);
    expect(tools).toEqual(expect.arrayContaining(['flow.background.list', 'flow.background.read']));
    expect(tools.includes('flow.background.propose')).toBe(current === member);
    expect(ctx.flowSnapshot).toContain(entry.id);
    expect(ctx.flowSnapshot).toContain(content.gist);
    expect(ctx.flowSnapshot).not.toContain(content.body);
    expect(ctx.runtimeSections.join('\n')).not.toContain(content.body);
  }
  expect((await step(unrelated.id, 'other')).flowSnapshot ?? '').not.toContain(entry.id);
  expect((await step(member.id, 'member', 1)).flowSnapshot ?? '').not.toContain(entry.id);

  const edited = { ...content, gist: '阶段代号已改为琥珀' };
  expect((await publish({ kind: 'update', entryId: entry.id, expectedRevision: entry.revision, content: edited })).status).toBe(200);
  const next = await step(member.id, 'next');
  expect(next.flowSnapshot).toContain(edited.gist);
  expect(next.flowSnapshot).not.toContain(content.gist);
}, 30_000);
