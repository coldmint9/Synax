import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { serveProviderHttp } from "../../../../test-fixtures/provider-http.js";
import { restartTestRuntime, selectV3TestHistory } from "../../../../test-fixtures/rust-runtime.js";
import { resetAgentRuntimeFixtures } from "../../agent-runtime/__tests__/agent-runtime-fixtures.js";
import { ensureSynaxAgentRegistered } from "../../agent-runtime/synax/index.js";
import { runtimeSessionControl } from "../../agent-runtime/sidecar/runtime-session-control.js";
import { AgentRuntimeError } from "../../agent-runtime/runtime-errors.js";
import { toModelToolName } from "../../agent-runtime/loop-ai-tools.js";
import { permissionRulesForTier } from "../../agent-runtime/permission-tiers.js";
import { agentRuntimeStore } from "../../agent-runtime/session-store.js";
import { getGlobalConfig, updateGlobalConfig } from "../../../infrastructure/runtime/config/config-store.js";
import { DATA_ROOT } from "../../../infrastructure/runtime/env.js";
import { publishHostOrigin } from "../../../infrastructure/runtime/host-origin.js";
import { flowRoutes, startFlowRuntime, stopFlowRuntime } from "../../../composition/flow.js";
import { installRuntimeAccess } from "../../../transport/http/middleware/runtime-access.js";
import { memberSessionId } from "../member-session-service.js";
import { emptyBoard, memberBoardKey } from "../member-board-repository.js";
import { createFlowLedger } from "../ledger-factory.js";
import { createAgentRuntimeFlowPort } from "../delivery-adapter.js";
import type { FlowLedger } from "../flow-ports.js";
import type { FlowChannel, FlowMember, FlowThread } from "../../../../../packages/contracts/flow.js";

interface Frame {
  messages: {
    role: string;
    content: unknown;
    tool_call_id?: string;
    tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  }[];
  tools: { function: { name: string; description?: string; parameters?: unknown } }[];
}
interface ProviderDelta {
  content?: string;
  tool_calls?: { index: number; id: string; type: "function"; function: { name: string; arguments: string } }[];
}
interface Sample {
  ms: number;
  bytes: number;
  systemBytes: number;
  tools: number;
  skillReceipts: number;
}
interface AdmissionFailure { code: string }
type Attempt = Sample | AdmissionFailure;
const member: FlowMember = { agentId: "bot", name: "审核员", role: "统筹", hue: 0, joinedSeq: 0 };
const projectId = "project-alpha";
const port = createAgentRuntimeFlowPort();
selectV3TestHistory();
let ledger: FlowLedger;
let workspace: string;
let activeRooms: FlowChannel[];
let frames: { body: Frame; receivedAt: number; bytes: number }[];
let nextFrame: (() => void) | undefined;
let beforeResponse: ((frame: Frame) => Promise<void>) | undefined;
let scriptedResponse: ((frame: Frame) => ProviderDelta) | undefined;
let scriptError: unknown;

async function startWireFlow() {
  ledger = await createFlowLedger({ mode: "sidecar" });
  expect(await startFlowRuntime({ ledger, listChannels: async () => activeRooms, digestModel: null,
    reconcileIntervalMs: process.env.FLOW_BENCH_REPORT ? 60_000 : 350,
    dispatcher: { batchQuietMs: 5, batchMaxWaitMs: 20 } })).toEqual({ running: true });
}

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  workspace = await mkdtemp(path.join(os.tmpdir(), "flow-wire-"));
  
  await writeFile(path.join(DATA_ROOT, "projects.json"), JSON.stringify({
    items: [{ id: projectId, source: { localPath: workspace } }],
  }));
  frames = [];
  activeRooms = [];
  beforeResponse = undefined;
  scriptedResponse = undefined;
  scriptError = undefined;
  const baseUrl = await serveProviderHttp(async (_url, init) => {
    const receivedAt = performance.now();
    const raw = String(init.body);
    frames.push({ body: JSON.parse(raw), receivedAt, bytes: Buffer.byteLength(raw) });
    nextFrame?.();
    await beforeResponse?.(frames[frames.length - 1]!.body);
    let delta: ProviderDelta = { content: "已收到。" };
    try {
      delta = scriptedResponse?.(frames[frames.length - 1]!.body) ?? delta;
    } catch (error) {
      scriptError ??= error;
    }
    const reply = { id: "local-fixture", object: "chat.completion.chunk", model: "fixture", created: 0,
      choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] };
    return new Response(`data: ${JSON.stringify(reply)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  updateGlobalConfig({ defaultApiProviderId: "openai", providerConnections: {
    openai: { providerId: "openai", apiKey: "fixture", baseUrl,
      extra: { kind: "api", apiFormat: "openai", model: "fixture" } },
  } }, "flow-wire-test");
  await startWireFlow();
}, 30_000);

afterEach(async () => {
  nextFrame = undefined;
  await stopFlowRuntime();
  vi.unstubAllEnvs();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

async function waitForFrame(from: number, text: string) {
  for (;;) {
    const match = frames.slice(from).find(frame => JSON.stringify(frame.body.messages).includes(text));
    if (match) return match;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { nextFrame = undefined; reject(new Error("No matching provider request")); }, 10_000);
      nextFrame = () => { clearTimeout(timer); nextFrame = undefined; resolve(); };
    });
  }
}

async function waitForRun(sessionId: string, runId: string) {
  await expect.poll(async () => (await port.listRuns(sessionId)).find(run => run.runId === runId)?.status,
    { interval: 10, timeout: 10_000 }).toBe("completed");
  
  await expect.poll(async () => {
    const { run } = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
    return !run || run.status === "completed";
  }, { interval: 20, timeout: 10_000 }).toBe(true);
}

function post(route: string, body: unknown) {
  return flowRoutes.request(`http://localhost${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

function providerToolCall(frame: Frame, id: string, toolId: string, args: Record<string, unknown>): ProviderDelta {
  const name = toModelToolName(toolId);
  expect(frame.tools.map(tool => tool.function.name), `mounted tool ${toolId}`).toContain(name);
  return { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}

const onDemandSkills = {
  "synax-builtin/test-augmentation": "If a test exposes a product defect, report the defect instead of encoding the wrong behavior.",
  "synax-builtin/change-digest": "The diff and command output are the only evidence.",
};

it.each([
  { name: "only advertises", selected: false },
  { name: "preloads explicitly configured", selected: true },
])("$name task-specific skills for a direct member", async ({ selected }) => {
  const employee = { agentId: "dev", name: "实现助手", role: "实现", hue: 20, model: "openai/fixture",
    ...(selected ? { skillIds: Object.keys(onDemandSkills) } : {}) };
  const created = await post("/channels", { kind: "direct", projectId, name: "实现", members: [employee] });
  expect(created.status).toBe(201);
  const room = await created.json() as FlowChannel;
  const sessionId = memberSessionId(room.id, employee.agentId, 1);
  const question = "这个工作区叫什么名字？";
  const sent = await post(`/channels/${room.id}/messages`, { clientMessageId: "workspace-name", text: question, projectId });
  expect(sent.status).toBe(201);
  const { body } = await waitForFrame(0, question);
  const session = agentRuntimeStore.getSession(sessionId);
  expect(session.sessionMetadata?.flow).toMatchObject({ role: "member", agentId: "dev", memberName: "实现助手" });
  expect(session.skillIds).toEqual(selected ? Object.keys(onDemandSkills) : []);
  const system = JSON.stringify(body.messages.filter(message => message.role === "system"));
  const prompt = JSON.stringify(body.messages);
  expect(body.tools.map(tool => tool.function.name)).toContain(toModelToolName("skill.load"));
  for (const [skillId, excerpt] of Object.entries(onDemandSkills)) {
    expect(system).toContain(skillId);
    if (selected) expect(prompt).toContain(excerpt);
    else expect(prompt).not.toContain(excerpt);
  }
  const [run] = await port.listRuns(sessionId);
  await waitForRun(sessionId, run!.runId);
  if (selected) return;

  const skillId = "synax-builtin/change-digest";
  const callId = "load_change_digest_on_demand";
  scriptedResponse = frame => frame.messages.some(message => message.tool_call_id === callId)
    ? { content: "可以整理变更说明。" }
    : providerToolCall(frame, callId, "skill.load", { skillId });
  const from = frames.length;
  const requested = await port.submit(sessionId, "请根据已有改动写一份变更说明。", "request-digest", { mode: "turn", origin: "agent" });
  const loaded = (await waitForFrame(from, onDemandSkills[skillId])).body;
  expect(JSON.stringify(loaded.messages.find(message => message.tool_call_id === callId)?.content)).toContain(onDemandSkills[skillId]);
  await waitForRun(sessionId, requested.runId);
  if (scriptError) throw scriptError;

  scriptedResponse = undefined;
  const unrelated = "今天星期几？";
  const beforeUnrelated = frames.length;
  const next = await port.submit(sessionId, unrelated, "unrelated-question", { mode: "turn", origin: "agent" });
  const followup = (await waitForFrame(beforeUnrelated, unrelated)).body;
  expect(JSON.stringify(followup.messages)).not.toContain(onDemandSkills[skillId]);
  await waitForRun(sessionId, next.runId);
}, 30_000);

it("reads an HTTP response with curl from an unrestricted coordinator session", async () => {
  const content = "article-" + randomUUID();
  const endpoint = await serveProviderHttp(async () => new Response(content));
  const employee = { agentId: member.agentId, name: member.name, hue: member.hue, role: "统筹", permissionTier: "unrestricted",
    skillIds: ["synax-builtin/requirement-breakdown", "synax-builtin/session-handoff"], model: "openai/fixture" };
  const created = await post("/channels", { kind: "direct", projectId, name: "网页查询", members: [employee] });
  expect(created.status).toBe(201);
  const room = await created.json() as FlowChannel;
  const callId = "call_fetch_article";
  let receipt: unknown;
  scriptedResponse = frame => {
    const result = frame.messages.find(message => message.role === "tool" && message.tool_call_id === callId);
    if (result) {
      receipt = result.content;
      return { content: "已读取。" };
    }
    return providerToolCall(frame, callId, "bash", { command: `curl -fsS ${endpoint}` });
  };
  const question = "读取这篇文章 " + endpoint;
  expect((await post(`/channels/${room.id}/messages`, { clientMessageId: "article", text: question, projectId })).status).toBe(201);
  await waitForFrame(0, question);
  const sessionId = memberSessionId(room.id, employee.agentId, 1);
  const [run] = await port.listRuns(sessionId);
  await waitForRun(sessionId, run!.runId);
  if (scriptError) throw scriptError;
  expect(JSON.stringify(receipt)).toContain(content);
}, 30_000);

it("uses ordinary auto-review rules in a reviewer's member conversation", async () => {
  const employee = { agentId: member.agentId, name: member.name, hue: member.hue, role: "评审", permissionTier: "auto", model: "openai/fixture" };
  const created = await post("/channels", { kind: "direct", projectId, name: "评审", members: [employee] });
  expect(created.status).toBe(201);
  const room = await created.json() as FlowChannel;
  const question = "介绍一下你的职责";
  expect((await post(`/channels/${room.id}/messages`, { clientMessageId: "review", text: question, projectId })).status).toBe(201);
  await waitForFrame(0, question);
  const sessionId = memberSessionId(room.id, employee.agentId, 1);
  expect(agentRuntimeStore.getSession(sessionId).permissionRules).toEqual(permissionRulesForTier("auto"));
  const [run] = await port.listRuns(sessionId);
  await waitForRun(sessionId, run!.runId);
}, 30_000);


it("registers a schedule through a chat tool call and pauses it from the direct drawer endpoint", async () => {
  const { agentId, name, role, hue } = member;
  const created = await post("/channels", { kind: "direct", projectId, name, members: [{
    agentId, name, role, hue, model: "openai/fixture",
  }] });
  const room = await created.json() as FlowChannel;
  const at = new Date(Date.now() + 12_000).toISOString();
  const question = "稍后提醒我检查日报";
  scriptedResponse = frame => {
    if (frame.messages.some(m => m.tool_call_id === "call_ack")) return { content: "已回复。" };
    if (frame.messages.some(m => m.tool_call_id === "call_schedule"))
      return providerToolCall(frame, "call_ack", "flow.post", { text: "稍后提醒你检查日报。", replyTo: ["m_clock"] });
    return providerToolCall(frame, "call_schedule", "thread.schedule", { at, instruction: "提醒我检查日报", mode: "remind", sourceMessageId: "m_clock" });
  };
  expect((await post(`/channels/${room.id}/messages`, { clientMessageId: "clock", text: question, projectId })).status).toBe(201);
  await waitForFrame(0, question);
  const session = memberSessionId(room.id, agentId, 1);
  const [run] = await port.listRuns(session);
  await waitForRun(session, run!.runId);
  if (scriptError) throw scriptError;
  const snapshot = await (await flowRoutes.request(`http://localhost/channels/${room.id}/snapshot`)).json();
  const source = snapshot.live.find((e: {type: string}) => e.type === "live.schedules");
  expect(source.tasks).toEqual([expect.objectContaining({ enabled: true, until: at, instruction: "提醒我检查日报" })]);
  const response = await flowRoutes.request(`http://localhost/channels/${room.id}/schedules/${room.id}/${source.tasks[0].key}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }),
  });
  expect(response.status).toBe(200);
  expect((await response.json()).tasks[0].enabled).toBe(false);

  const reminder = "该检查日报了。";
  scriptedResponse = frame => frame.messages.some(m => m.tool_call_id === "call_reminder")
    ? { content: "已提醒。" }
    : providerToolCall(frame, "call_reminder", "flow.post", { text: reminder });
  const resumed = await flowRoutes.request(`http://localhost/channels/${room.id}/schedules/${room.id}/${source.tasks[0].key}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }),
  });
  expect(resumed.status).toBe(200);
  activeRooms.push(room);
  await expect.poll(async () => (await ledger.read({ channelId: room.id, after: 0 })).events.some(e =>
    e.type === "message.posted" && e.actor.kind === "agent" && e.payload.text === reminder),
    { interval: 100, timeout: 20_000 }).toBe(true);
  if (scriptError) throw scriptError;
}, 30_000);

it("lets a direct member recruit a batch through a provider tool call", async () => {
  const { agentId, name, role, hue } = member;
  const create = await post("/channels", { kind: "direct", projectId, name, members: [{
    agentId, name, role, hue, model: "openai/fixture",
  }] });
  expect(create.status).toBe(201);
  const room = await create.json() as FlowChannel;
  const specs = [{ name: "文案", role: "校对" }, { name: "资料", role: "整理" }];
  const callId = "call_recruit";
  scriptedResponse = frame => {
    if (frame.messages.some(message => message.tool_call_id === callId)) return { content: "已创建。" };
    return providerToolCall(frame, callId, "peer.recruit", { batchId: "editors", members: specs });
  };
  const question = "请帮我创建文案和资料两个 Bot";
  const sent = await post(`/channels/${room.id}/messages`, { clientMessageId: "hire", text: question, projectId });
  expect(sent.status).toBe(201);
  await waitForFrame(0, question);
  const sessionId = memberSessionId(room.id, agentId, 1);
  const [run] = await port.listRuns(sessionId);
  await waitForRun(sessionId, run!.runId);
  if (scriptError) throw scriptError;
  const receipt = frames.flatMap(frame => frame.body.messages).find(message => message.tool_call_id === callId);
  expect(receipt).toBeDefined();
  const result = typeof receipt!.content === "string" ? JSON.parse(receipt!.content) : receipt!.content;
  expect(result).toMatchObject({ members: specs.map(spec => ({ name: spec.name, directChannelId: expect.any(String) })) });
  for (const contact of result.members) {
    expect(await ledger.listMembers(contact.directChannelId)).toMatchObject([{ agentId: contact.agentId, name: contact.name }]);
  }
}, 30_000);

it("lets a member change another bot's duties through the provider tool", async () => {
  const self = await post("/members", { projectId, config: { name: "主编", role: "编辑", hue: 25, model: "openai/fixture" } });
  const { channel, member: editor } = await self.json() as { channel: FlowChannel; member: FlowMember };
  const other = await post("/members", { projectId, config: { name: "助手", role: "整理", hue: 60, permissionTier: "auto" } });
  const { channel: direct, member: assistant } = await other.json() as { channel: FlowChannel; member: FlowMember };
  const callId = "call_peer_update";
  const changes = { agentId: assistant.agentId, role: "校对", capabilities: [{ id: "proofread", description: "校对文稿" }] };
  scriptedResponse = frame => frame.messages.some(message => message.tool_call_id === callId)
    ? { content: "已更新。" } : providerToolCall(frame, callId, "peer.update", changes);
  const question = "请把助手的职责改为校对";
  expect((await post(`/channels/${channel.id}/messages`, { clientMessageId: "edit-peer", text: question, projectId })).status).toBe(201);
  await waitForFrame(0, question);
  const sessionId = memberSessionId(channel.id, editor.agentId, 1);
  const [run] = await port.listRuns(sessionId);
  await waitForRun(sessionId, run!.runId);
  if (scriptError) throw scriptError;
  expect(await ledger.listMembers(direct.id)).toMatchObject([{ ...changes, name: "助手", permissionTier: "auto" }]);
}, 30_000);

it("delivers an inline preview from the direct member tool to durable channel history", async () => {
  const { agentId, name, role, hue } = member;
  const create = await post("/channels", { kind: "direct", projectId, name: "对话预览", members: [{
    agentId, name, role, hue, model: "openai/fixture",
  }] });
  expect(create.status, await create.clone().text()).toBe(201);
  const room = await create.json() as FlowChannel;
  const sessionId = memberSessionId(room.id, member.agentId, 1);
  const question = "在对话里展示动画";
  const visualization = {
    title: "划船动画",
    html: "<style>@keyframes row{to{transform:translateX(2rem)}}</style><p style='animation:row 2s alternate infinite'>划船</p>",
  };
  const callId = "call_flow_preview";
  scriptedResponse = frame => {
    const receipt = frame.messages.find(message => message.tool_call_id === callId);
    if (receipt) {
      const result = typeof receipt.content === "string" ? JSON.parse(receipt.content) : receipt.content;
      expect(result).toMatchObject({ posted: true, visualizationPosted: true });
      return { content: "已回复。" };
    }
    const definition = frame.tools.find(tool => tool.function.name === toModelToolName("flow.post"))?.function;
    expect(definition?.description).toContain("visualization（title + html");
    expect(definition?.parameters).toMatchObject({ properties: { visualization: expect.any(Object) } });
    return providerToolCall(frame, callId, "flow.post", { text: "可以在下方查看动画。", replyTo: ["m_inline-preview"], visualization });
  };

  const sent = await post(`/channels/${room.id}/messages`, { clientMessageId: "inline-preview", text: question, projectId });
  expect(sent.status).toBe(201);
  const { body } = await waitForFrame(0, question);
  const system = JSON.stringify(body.messages.filter(message => message.role === "system"));
  expect(system).toContain("flow.post 的 visualization");
  expect(system).not.toContain("## Response presentation");
  const [run] = await port.listRuns(sessionId);
  await waitForRun(sessionId, run!.runId);
  if (scriptError) throw scriptError;
  const page = await ledger.read({ channelId: room.id, after: 0 });
  const replies = page.events.filter(event => event.type === "message.posted" && event.actor.kind === "agent");
  expect(replies).toHaveLength(1);
  expect(replies[0]?.payload).toMatchObject({ replyTo: ["m_inline-preview"], visualization });
}, 30_000);

it("sends the configured DM role and only the latest board to the provider, with channel-scoped tools", async () => {
  const instruction = "ROLE-PREF-" + randomUUID();
  const charter = "ROOM-CHARTER-" + randomUUID();
  const created = await post("/channels", { kind: "direct", projectId, name: "直聊", charter,
    members: [{ agentId: member.agentId, name: member.name, role: member.role, hue: member.hue, instructions: instruction, model: "openai/fixture" }] });
  expect(created.status).toBe(201);
  const channel = await created.json() as FlowChannel;
  const id = memberSessionId(channel.id, member.agentId, 1);
  const boardKey = memberBoardKey(member.agentId);
  const oldNote = "PREVIOUS-NOTE-" + randomUUID();
  const newNote = "CURRENT-NOTE-" + randomUUID();
  await ledger.putMeta(channel.id, boardKey, { ...emptyBoard(member.agentId), note: oldNote }, 0);
  const first = "记录这个状态-" + randomUUID();
  const sent = await post(`/channels/${channel.id}/messages`, { clientMessageId: "first", text: first, projectId });
  expect(sent.status).toBe(201);
  const { body } = await waitForFrame(0, first);
  const system = JSON.stringify(body.messages.filter(m => m.role === "system"));
  expect(system).toContain(instruction);
  expect(system).toContain(charter);
  expect(system).toContain("统筹");
  expect(system).not.toContain(oldNote);
  expect(JSON.stringify(body.messages)).toContain(oldNote);
  const names = body.tools.map(tool => tool.function.name);
  expect(names).toContain("flow_message_read");
  expect(names.some(name => /flow[._]post$/.test(name))).toBe(true);
  expect(names).toEqual(expect.arrayContaining(["peer_ask", "peer_tell", "peer_directory", "peer_rules", "peer_recruit"]));
  const startTool = body.tools.find(tool => tool.function.name === "thread_start");
  
  expect(startTool?.function.parameters).not.toMatchObject({ properties: { to: expect.anything() } });
  const latest = (await port.listRuns(id))[0]!;
  await waitForRun(id, latest.runId);

  const board = await ledger.getMeta<ReturnType<typeof emptyBoard>>(channel.id, boardKey);
  await ledger.putMeta(channel.id, boardKey, { ...board!.value, note: newNote }, board!.version);
  const second = "读取现在的状态-" + randomUUID();
  const from = frames.length;
  const submitted = await port.submit(id, second, "followup-" + randomUUID(), { mode: "turn", origin: "agent" });
  const next = (await waitForFrame(from, second)).body;
  expect(JSON.stringify(next.messages.filter(m => m.role === "system"))).toBe(system);
  expect(JSON.stringify(next.messages)).toContain(first);
  expect(JSON.stringify(next.messages)).toContain(newNote);
  expect(JSON.stringify(next.messages)).not.toContain(oldNote);
  await waitForRun(id, submitted.runId);

  const updatedCharter = "UPDATED-CHARTER-" + randomUUID();
  const changed = await flowRoutes.request(`http://localhost/channels/${channel.id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ charter: updatedCharter }),
  });
  expect(changed.status).toBe(200);
  const third = "按更新后的约定复核-" + randomUUID();
  const fromThird = frames.length;
  const updated = await port.submit(id, third, "updated-" + randomUUID(), { mode: "turn", origin: "agent" });
  const changedFrame = (await waitForFrame(fromThird, third)).body;
  const changedSystem = JSON.stringify(changedFrame.messages.filter(m => m.role === "system"));
  expect(changedSystem).toContain(updatedCharter);
  expect(changedSystem).not.toContain(charter);
  expect(changedSystem).toContain(instruction);
  await waitForRun(id, updated.runId);
}, 40_000);

it("carries original evidence to the executor and delivers the failed check to the room", async () => {
  const freezeMember = Promise.withResolvers<void>();
  const freezeExecutor = Promise.withResolvers<void>();
  const original = "ORIGINAL-REQUEST-" + randomUUID();
  const brief = "EXECUTOR-BRIEF-" + randomUUID();
  const unrelated = "OTHER-ROOM-ITEM-" + randomUUID();
  await seedChannel("other-room", true);
  await ledger.append("other-room", [{ type: "message.posted", actor: { kind: "system" },
    payload: { messageId: "unrelated-item", text: unrelated } }]);
  beforeResponse = async frame => {
    const words = JSON.stringify(frame.messages);
    if (words.includes(brief)) await freezeExecutor.promise;
    else if (words.includes(original)) await freezeMember.promise;
  };
  try {
    const employee = { agentId: "dev", name: "维护者", role: "排障", hue: 20, model: "openai/fixture",
    skillIds: ["synax-builtin/systematic-debugging"] };
    const created = await post("/channels", { kind: "direct", projectId, name: "验证", members: [employee] });
    expect(created.status).toBe(201);
    const room = await created.json() as FlowChannel;
    activeRooms.push(room);
    const sent = await post(`/channels/${room.id}/messages`, { clientMessageId: "request", text: original, projectId });
    expect(sent.status).toBe(201);
    await waitForFrame(0, original);
    const id = memberSessionId(room.id, employee.agentId, 1);
    const [run] = await port.listRuns(id);
    const start = await post("/agent-tools", { sessionId: id, runId: run!.runId, toolId: "thread.start",
      args: { title: "验收", brief, projectId } });
    expect(start.status).toBe(200);
    const { result } = await start.json() as { result: { threadId: string } };
    const record = await ledger.getMeta<{ view: FlowThread }>(room.id, "thread:" + result.threadId);
    const execId = record!.value.view.rootSessionId;
    const frame = (await waitForFrame(0, brief)).body;
    const skillCalls = frame.messages.flatMap((message, index) => message.role === "assistant"
      ? (message.tool_calls ?? []).filter(call => /skill[._]load$/.test(call.function.name)).map(call => ({ call, index }))
      : []);
    const loaded = skillCalls.find(({ call }) => call.function.arguments.includes("synax-builtin/systematic-debugging"));
    expect(loaded).toBeDefined();
    const receipt = frame.messages.slice(loaded!.index + 1)
      .find(message => message.role === "tool" && message.tool_call_id === loaded!.call.id);
    expect(JSON.stringify(receipt?.content ?? "")).toContain("For each candidate cause, write the observation that would prove it wrong.");
    const system = JSON.stringify(frame.messages.filter(m => m.role === "system"));
    const prompt = JSON.stringify(frame.messages);
    for (const [skillId, excerpt] of Object.entries(onDemandSkills)) {
      expect(system).toContain(skillId);
      expect(skillCalls.some(({ call }) => call.function.arguments.includes(skillId))).toBe(false);
      expect(prompt).not.toContain(excerpt);
    }
    expect(system).toContain("Flow 执行");
    expect(system).not.toContain(original);
    expect(JSON.stringify(frame.messages)).toContain(original);
    expect(JSON.stringify(frame.messages)).not.toContain(unrelated);
    expect(frame.tools.some(tool => /flow[._]result$/.test(tool.function.name))).toBe(false);
    expect(frame.tools.map(tool => tool.function.name)).not.toContain("flow_message_read");
    
    
  } finally {
    freezeMember.resolve();
    freezeExecutor.resolve();
  }
}, 50_000);


it("delivers a correction from the direct chat to the next model step in the same executor run", async () => {
  const memberGate = Promise.withResolvers<void>();
  const executorGate = Promise.withResolvers<void>();
  const request = `修复登录页 ${randomUUID()}`;
  const brief = `检查登录表单 ${randomUUID()}`;
  const correction = `更正：仅检查 B 分支 ${randomUUID()}`;
  beforeResponse = async (frame) => {
    const words = JSON.stringify(frame.messages);
    if (words.includes(brief)) await executorGate.promise;
    else if (words.includes(request)) await memberGate.promise;
  };
  try {
    const employee = { agentId: "dev", name: "维护者", role: "排障", hue: 20, model: "openai/fixture" };
    const created = await post("/channels", { kind: "direct", projectId, name: "更正", members: [employee] });
    expect(created.status).toBe(201);
    const room = await created.json() as FlowChannel;
    activeRooms.push(room);
    expect((await post(`/channels/${room.id}/messages`, { clientMessageId: "initial", text: request, projectId })).status).toBe(201);
    await waitForFrame(0, request);
    const id = memberSessionId(room.id, employee.agentId, 1);
    const [memberRun] = await port.listRuns(id);
    const start = await post("/agent-tools", { sessionId: id, runId: memberRun!.runId, toolId: "thread.start",
      args: { title: "登录页", brief, projectId } });
    expect(start.status).toBe(200);
    const { result } = await start.json() as { result: { threadId: string } };
    const record = await ledger.getMeta<{ view: FlowThread }>(room.id, "thread:" + result.threadId);
    const execId = record!.value.view.rootSessionId;
    await waitForFrame(0, brief);
    const [execution] = await port.listRuns(execId);

    expect((await post(`/channels/${room.id}/messages`, {
      clientMessageId: "direction-change", text: correction, replyToThreadId: result.threadId,
    })).status).toBe(201);
    await expect.poll(async () => (await ledger.read({ channelId: room.id, limit: 100 })).events.some(
      (event) => event.type === "delivery.accepted" && event.payload.threadId === result.threadId
        && event.payload.runId === execution!.runId && event.payload.messageIds.includes("m_direction-change"),
    ), { timeout: 8000 }).toBe(true);
    executorGate.resolve();
    const next = (await waitForFrame(0, correction)).body;
    expect(next.tools.map(tool => tool.function.name)).not.toContain("flow_result");
    expect((await port.listRuns(execId)).map(run => run.runId)).toEqual([execution!.runId]);
  } finally {
    executorGate.resolve();
    memberGate.resolve();
  }
}, 40_000);

const scenarios = ["ordinary", "direct", "group", "executor", "skilledExecutor"] as const;
type Scenario = typeof scenarios[number];

async function seedChannel(channelId: string, group: boolean) {
  await ledger.createChannel({ channel: { id: channelId, projectId, name: channelId, kind: group ? "container" : "direct", memberCap: 8 },
    members: group ? [member, { ...member, agentId: "peer", name: "测试员", joinedSeq: 1 }] : [member] });
  await ledger.putMeta(channelId, memberBoardKey(member.agentId), { ...emptyBoard(member.agentId), note: "只汇报已验证结论" }, 0);
  await ledger.putMeta(channelId, "summary", { version: 1, throughSeq: 1, text: "发布前须给出验证结果", source: "extract",
    at: "2026-01-01T00:00:00Z", items: { decisions: [], conventions: ["发布前须给出验证结果"], openQuestions: [], context: [] } }, 0);
  const eventCount = group ? 120 : 10;
  for (let offset = 0; offset < eventCount; offset += 10) {
    await ledger.append(channelId, Array.from({ length: 10 }, (_, i) => ({ type: "message.posted", actor: { kind: "system" },
      payload: { messageId: "msg-" + (offset + i), text: "检查现有回归测试及发布安排。".repeat(4) } })));
  }
  for (let i = 0; i < (group ? 24 : 1); i++) {
    const at = new Date(Date.UTC(2026, 0, i + 1)).toISOString();
    const view: FlowThread = { id: "task-" + i, channelId, projectId, title: "验证变更 " + i, brief: "检查发布前的回归结果",
      rootSessionId: "s_task_" + i, ownerAgentId: i % 2 ? "peer" : member.agentId, status: "running", revision: 1, createdAt: at, updatedAt: at };
    await ledger.putMeta(channelId, "thread:" + view.id, { view }, 0);
  }
}

async function measureTurn(id: string, message: string, requestId: string): Promise<Attempt> {
  const from = frames.length;
  const start = performance.now();
  const accepted = await port.submit(id, message, requestId, { origin: "agent", mode: "turn" }).catch((error: unknown) => {
    if (error instanceof AgentRuntimeError && ["SESSION_BUSY", "STALE_EPOCH", "STALE_REVISION"].includes(error.code)) {
      return { code: error.code };
    }
    throw error;
  });
  if ("code" in accepted) return accepted;
  const frame = await waitForFrame(from, message);
  await waitForRun(id, accepted.runId);
  const skillCalls = new Set(frame.body.messages.flatMap(message =>
    (message.tool_calls ?? []).filter(call => /skill[._]load$/.test(call.function.name)).map(call => call.id)));
  return { ms: frame.receivedAt - start, bytes: frame.bytes, tools: frame.body.tools.length,
    skillReceipts: frame.body.messages.filter(message => message.role === "tool" && message.tool_call_id && skillCalls.has(message.tool_call_id)).length,
    systemBytes: Buffer.byteLength(JSON.stringify(frame.body.messages.filter(m => m.role === "system"))) };
}

async function measure(scenario: Scenario, serial: number): Promise<{ first: Attempt; followup?: Attempt }> {
  const id = "s_flow_wire_" + randomUUID();
  const dm = scenario === "direct";
  const role = scenario === "executor" || scenario === "skilledExecutor" ? "executor" : "member";
  const marker = { role, channelId: dm ? "bench-direct" : "bench-group", channelKind: dm ? "direct" : "container",
    agentId: member.agentId, epoch: 1, prompt: "按照角色检查结果，并将可验证的依据交付给用户。",
    ...(role === "executor" ? { threadId: "task-0" } : {}) };
  await port.createSession({ sessionId: id, projectId, profileId: "synax", prompt: "检查发布状态", workDir: workspace,
    metadata: scenario === "ordinary" ? {} : { flow: marker }, config: {
      model: "openai/fixture", permissionTier: "unrestricted", mode: "chat",
      ...(scenario === "skilledExecutor" ? { skillIds: ["synax-builtin/systematic-debugging", "synax-builtin/test-augmentation"] } : {}),
    } });
  const first = await measureTurn(id, "给出经过验证的结论 " + serial, "bench-" + serial);
  if ("code" in first || process.env.FLOW_BENCH_FOLLOWUP !== "1") return { first };
  if (role === "member" && scenario !== "ordinary") {
    const key = memberBoardKey(member.agentId);
    const current = await ledger.getMeta<ReturnType<typeof emptyBoard>>(marker.channelId, key);
    await ledger.putMeta(marker.channelId, key, { ...current!.value, note: "本轮核对记录 " + serial }, current!.version);
  }
  const followup = await measureTurn(id, "复核现在的状态 " + serial, "followup-" + serial);
  return { first, followup };
}



it.skipIf(!process.env.FLOW_BENCH_REPORT)("benchmarks first upstream delivery on a local Rust ledger", async () => {
  await seedChannel("bench-direct", false);
  await seedChannel("bench-group", true);
  const samples = Number(process.env.FLOW_BENCH_SAMPLES ?? 40);
  if (!Number.isInteger(samples) || samples < 1 || samples > 100) throw new Error("Invalid FLOW_BENCH_SAMPLES");
  const result: Record<Scenario, Sample[]> = { ordinary: [], direct: [], group: [], executor: [], skilledExecutor: [] };
  const followup: Record<Scenario, Sample[]> = { ordinary: [], direct: [], group: [], executor: [], skilledExecutor: [] };
  const failures: { scenario: Scenario; round: number; turn: number; code: string; warmup: boolean }[] = [];
  let serial = 0;
  for (let round = 0; round < samples + 3; round++) {
    for (let i = 0; i < scenarios.length; i++) {
      const scenario = scenarios[(round + i) % scenarios.length]!;
      const sample = await measure(scenario, serial++);
      for (const [turn, attempt] of [sample.first, sample.followup].entries()) {
        if (!attempt) continue;
        if ("code" in attempt) {
          failures.push({ scenario, round, turn: turn + 1, code: attempt.code, warmup: round < 3 });
        } else if (round >= 3) {
          (turn === 0 ? result : followup)[scenario].push(attempt);
        }
      }
    }
  }
  await writeFile(process.env.FLOW_BENCH_REPORT!, JSON.stringify({ samples, warmup: 3, result, followup, failures }, null, 2));
  expect(failures.filter(failure => !failure.warmup), "Measured turns rejected during admission").toEqual([]);
}, 30 * 60_000);
