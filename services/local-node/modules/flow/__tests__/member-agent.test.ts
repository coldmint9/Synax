




import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowEvent, FlowMember, FlowMessageAttachment, FlowPeerPeekResult, FlowThreadResult } from "../../../../../packages/contracts/flow.js";
import { flowMemberAgentEnabled } from "../../../../../packages/contracts/flow.js";
import { flowAgentTools, setFlowAgentToolHandler } from "../../agent-runtime/tools/flow-tools.js";
import { flowResidentToolIds, flowRoleMount } from "../../agent-runtime/tool-mount-policy.js";
import { flowMemberTurnError, setFlowTurnToolCallReader } from "../../agent-runtime/control-policy.js";
import type { FlowRouteDecision } from "../flow-ports.js";
import { FlowSignalBus } from "../flow-signals.js";
import { FLOW_MEMBER_RUN_RETRIES } from "../member-agent-service.js";
import type { FlowRouteDecisionWithMode } from "../router-policy.js";
import { checkHandoff } from "../handoff-policy.js";
import { renderHandoffPacket } from "../handoff-service.js";
import { normalizeResult, resultKey } from "../thread-result-repository.js";
import { mergeAcceptance, withCurrentAcceptance } from "../thread-acceptance.js";
import { FlowMemberDirectoryService } from "../member-directory-service.js";
import { FlowChannelService } from "../channel-service.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { appendEntries, flowBatchId, FLOW_UNKNOWN_ATTEMPTS } from "../mailbox-service.js";
import { memberInboxKey, memberRequestId, type FlowMemberInbox } from "../member-inbox-service.js";
import { ngramContainment } from "../member-voice.js";
import { createFlowOrchestrator, type FlowOrchestratorHandle } from "../orchestrator.js";
import { pickOwnerByCapability } from "../router-policy.js";
import { FlowThreadRepository } from "../thread-repository.js";
import { delegatedThreadKey, flowWorkId, workKey, type FlowWorkRecord } from "../work-ledger.js";
import { createBackgroundService } from "../../../../../packages/memory/src/background-service.js";
import { createBackgroundFileStore } from "../../../../../packages/memory/src/store/background-file-store.js";
import type { BackgroundService } from "../../../../../packages/memory/src/background-contracts.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

const CH = "ch1";

const members: FlowMember[] = [
  {
    agentId: "dbg", name: "阿澈", role: "排障", hue: 0, joinedSeq: 0, capabilities: [
      { id: "diagnose", description: "定位缺陷或异常行为的根因" },
      { id: "fix", description: "在根因处做最小修复并补回归测试" },
    ],
  },
  { agentId: "ver", name: "老砚", role: "验证", hue: 0, joinedSeq: 1, capabilities: [
    { id: "verify", description: "运行检查并判断改动是否可交付" },
  ] },
  { agentId: "rev", name: "柚子", role: "评审", hue: 0, joinedSeq: 2, capabilities: [
    { id: "review", description: "审查代码改动，列出缺陷与风险" },
  ] },
];


const TRANSCRIPT = "查到根因了：登录后白屏是因为 AuthProvider 在 token 刷新失败时把 user 置成了 undefined，而 Layout 组件直接解构 user.profile 导致渲染崩溃。我已经在 AuthProvider 里加了兜底并补了回归测试。";

let ledger: MemoryFlowLedger;
let runtime: FakeFlowRuntime;
let repo: FlowThreadRepository;
let o: FlowOrchestratorHandle;
let on: boolean;
let background: BackgroundService | null;
let errors: string[];

let workspaceDirs: (projectId: string) => string | null;

async function boot(): Promise<void> {
  const signals = new FlowSignalBus();
  const channels = new FlowChannelService({ ledger, signals });
  o = createFlowOrchestrator({
    directory: new FlowMemberDirectoryService({ channels: () => channels }),
    ledger, signals, runtime, maxConcurrentRuns: 4,
    listChannels: ledger.listChannels.bind(ledger),
    reconcileIntervalMs: 60_000,
    memberAgent: () => on,
    background: async () => background,
    workspaceDir: (projectId: string) => workspaceDirs(projectId),
    workspaceName: (projectId: string) => (projectId === "p2" ? "智能客服" : "仓库"),
    onError: (scope, error) => { errors.push(`${scope}: ${error instanceof Error ? error.stack : String(error)}`); },
  });
  await o.start();
}

const settle = async () => {
  for (let i = 0; i < 300; i += 1) await new Promise((r) => setImmediate(r));
  await o.members!.settled();
};

let msgN = 0;
async function post(text: string, mentions?: string[], projectId?: string, attachments?: FlowMessageAttachment[]): Promise<string> {
  const messageId = `u${++msgN}`;
  await ledger.append(CH, [{
    type: "message.posted",
    actor: { kind: "user" },
    payload: {
      messageId,
      text,
      ...(projectId ? { projectId } : {}),
      ...(mentions?.length ? { options: { mentionAgentIds: mentions } } : {}),
      ...(attachments?.length ? { attachments } : {}),
    },
    idempotencyKey: `msg:${messageId}`,
  }]);
  return messageId;
}

const decision = (patch: Partial<FlowRouteDecision> & Pick<FlowRouteDecision, "messageIds" | "action">): FlowRouteDecision => ({ channelId: CH, confidence: 0.9, source: "model", ...patch });

async function events(): Promise<FlowEvent[]> {
  const out: FlowEvent[] = [];
  for (const channel of await ledger.listChannels()) {
    out.push(...(await ledger.read({ channelId: channel.id, after: 0, limit: 500 })).events);
  }
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.seq - b.seq);
}

async function memberDirectId(agentId: string): Promise<string | undefined> {
  for (const channel of await ledger.listChannels()) {
    if (channel.kind !== "direct") continue;
    const members = await ledger.listMembers(channel.id);
    if (members.some((item) => item.agentId === agentId)) return channel.id;
  }
  return undefined;
}

async function projectFor(agentId: string) {
  const service = new FlowChannelService({
    ledger,
    signals: new FlowSignalBus(),
    liveValues: () => [],
    newChannelId: () => "unused",
  });
  const summaries = await service.channelSummaries("p1");
  const directId = await memberDirectId(agentId);
  const snap = directId ? await service.snapshot(directId) : null;
  return { service, directId, summaries, snap };
}

function projectedTexts(snap: Awaited<ReturnType<FlowChannelService["snapshot"]>> | null): string[] {
  return (snap?.projectedEvents ?? [])
    .filter((event): event is Extract<FlowEvent, { type: "message.posted" }> => event.type === "message.posted")
    .map((event) => event.payload.text);
}

function userFacingEscalateCopy(snap: Awaited<ReturnType<FlowChannelService["snapshot"]>> | null): {
  texts: string[];
  askLabels: string[];
  cardQuestions: string[];
  all: string[];
} {
  const events = snap?.projectedEvents ?? [];
  const texts = projectedTexts(snap);
  const askLabels = events
    .filter((event): event is Extract<FlowEvent, { type: "message.posted" }> => event.type === "message.posted")
    .flatMap((event) => (event.payload.ask ?? []).map((question) => question.label));
  const cardQuestions = events
    .filter((event): event is Extract<FlowEvent, { type: "card.posted" } | { type: "card.updated" }> => event.type === "card.posted" || event.type === "card.updated")
    .flatMap((event) => {
      const data = event.payload.card.data as { question?: unknown; questions?: Array<{ label?: unknown }> };
      const labels: string[] = [];
      if (typeof data.question === "string") labels.push(data.question);
      for (const question of data.questions ?? []) {
        if (typeof question.label === "string") labels.push(question.label);
      }
      return labels;
    });
  for (const card of snap?.cards ?? []) {
    const data = card.data as { question?: unknown; questions?: Array<{ label?: unknown }> };
    if (typeof data.question === "string") cardQuestions.push(data.question);
    for (const question of data.questions ?? []) {
      if (typeof question.label === "string") cardQuestions.push(question.label);
    }
  }
  return { texts, askLabels, cardQuestions, all: [...texts, ...askLabels, ...cardQuestions] };
}
const posted = async () => (await events()).filter((e): e is Extract<FlowEvent, { type: "message.posted" }> => e.type === "message.posted");


async function memberTurn(agentId: string): Promise<{ sessionId: string; runId: string }> {
  const record = await o.members!.sessions.get(CH, agentId);
  if (!record) throw new Error(`no member session for ${agentId}`);
  const session = runtime.sessions.get(record.sessionId)!;
  const run = [...session.runs].reverse().find((r) => r.requestId?.startsWith("flow-member:"));
  if (!run) throw new Error(`no member run for ${agentId}`);
  return { sessionId: record.sessionId, runId: run.runId };
}






async function holdMemberBatch(agentId: string, deadRetries: number): Promise<{ sessionId: string; index: number }> {
  const { sessionId } = await memberTurn(agentId);
  const box = await o.members!.inbox.get(CH, agentId);
  const entry = box.entries[0]!;
  const session = runtime.sessions.get(sessionId)!;
  
  Object.assign(session.runs.at(-1)!, { status: "failed", stopReason: "provider error" });
  session.status = "failed";
  for (let attempt = 1; attempt <= deadRetries; attempt += 1) {
    session.runs.push({
      runId: `run_dead_${attempt}`,
      requestId: memberRequestId(sessionId, entry.index, entry.index, attempt),
      status: "failed",
      stopReason: "provider error",
      message: null,
      origin: "agent",
      mode: "turn",
    });
  }
  await repo.mutate<FlowMemberInbox>(CH, memberInboxKey(agentId), (current) => ({
    ...current!,
    deliveredThrough: 0,
    inflight: {
      batchId: flowBatchId(current!.threadId, entry.index, entry.index),
      from: entry.index,
      through: entry.index,
      origin: "agent",
      requestId: memberRequestId(sessionId, entry.index, entry.index),
      attempts: 0,
    },
  }));
  return { sessionId, index: entry.index };
}

const tool = (call: { sessionId: string; runId: string | null }, toolId: string, args: Record<string, unknown>) =>
  o.members!.handleTool({ sessionId: call.sessionId, runId: call.runId, toolId, args });


async function endTurn(agentId: string): Promise<void> {
  const { sessionId } = await memberTurn(agentId);
  runtime.finish(sessionId, "completed");
  await settle();
}

async function threadSession(threadId: string): Promise<string> {
  return (await repo.getThread(CH, threadId))!.view.rootSessionId;
}







async function seedResult(threadId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const record = (await repo.restoreAcceptance(CH, (await repo.getThread(CH, threadId))!))!;
  const sessionId = record.view.rootSessionId;
  const runId = runtime.sessions.get(sessionId)!.runs.at(-1)!.runId;
  const reported = Array.isArray(args.checks) ? args.checks as Array<{ id?: unknown; status?: unknown }> : [];
  const gaps = reported.filter((check) => check.status !== "passed" && typeof check.id === "string").map((check) => check.id as string);
  const additions = [...new Set(gaps)].map((id) => ({ id, label: id }));
  const current = await repo.updateThread(CH, threadId, (thread) => {
    const acceptance = mergeAcceptance(thread.acceptance, additions);
    return acceptance.length && acceptance !== thread.acceptance ? { ...thread, acceptance } : undefined;
  }) ?? record;
  const result = normalizeResult(args as never, { threadId, runId, sessionId, at: new Date().toISOString() });
  const stored = await o.members!.results.put(CH, withCurrentAcceptance(current, result));
  return {
    stored: true,
    outcome: stored.outcome,
    ...(stored.missingChecks?.length ? { missingChecks: stored.missingChecks } : {}),
    ...(stored.unpassedChecks?.length ? { unpassedChecks: stored.unpassedChecks } : {}),
  };
}


async function executorDelivers(threadId: string, args: Record<string, unknown>, transcript = TRANSCRIPT, changed = true): Promise<string> {
  const sessionId = await threadSession(threadId);
  const s = runtime.sessions.get(sessionId)!;
  const runId = s.runs.at(-1)!.runId;
  await seedResult(threadId, args);
  runtime.replies.set(sessionId, transcript);
  if (changed) runtime.changes.set(sessionId, [{ path: "src/auth/AuthProvider.tsx", added: 12, deleted: 3 }, { path: "src/auth/AuthProvider.test.tsx", added: 30, deleted: 0 }]);
  runtime.finish(sessionId, "completed", "修好了");
  await settle();
  return runId;
}

beforeEach(async () => {
  ledger = new MemoryFlowLedger();
  runtime = new FakeFlowRuntime();
  repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
  on = true;
  background = null;
  errors = [];
  workspaceDirs = () => "/repo";
  msgN = 0;
  await ledger.createChannel({ channel: { id: CH, projectId: "p1", kind: "container", name: "排障群", memberCap: 8 }, members });
  await boot();
});

afterEach(async () => {
  await o.stop();
  expect(errors).toEqual([]);
});

describe("member agent", () => {
  it("is on unless explicitly disabled", () => {
    expect(flowMemberAgentEnabled(undefined)).toBe(true);
    expect(flowMemberAgentEnabled({ memberAgent: true })).toBe(true);
    expect(flowMemberAgentEnabled({ memberAgent: false })).toBe(false);
  });

  it("proposes once for the active workspace and reads the approved entry as an executor", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "flow-shared-background-"));
    background = createBackgroundService({ repository: createBackgroundFileStore(root) });
    setFlowAgentToolHandler(async (request) => ({ ok: true, result: await o.members!.handleTool(request) }));
    try {
      const previous = await post("仓库旧约定");
      const messageId = await post("用深蓝表示已核验");
      await o.applier.apply(decision({ messageIds: [messageId], action: "answer", agentId: "dbg", projectId: "p2" }));
      await settle();
      const turn = await memberTurn("dbg");
      const source = (await posted()).find((event) => event.payload.messageId === messageId)!;
      const older = (await posted()).find((event) => event.payload.messageId === previous)!;
      const content = { title: "核验颜色", gist: "深蓝表示已核验", body: "内部进度表中使用深蓝标识已核验。" };
      const args = { requestId: "verify-color", source: { seq: source.seq, messageId }, change: { kind: "create", content } };
      await expect(tool(turn, "flow.background.propose", { ...args, projectId: "p1" }))
        .rejects.toMatchObject({ code: "VALIDATION" });
      await expect(tool(turn, "flow.background.propose", { ...args, source: { seq: older.seq, messageId: previous } }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(tool(turn, "flow.background.propose", { ...args, source: { seq: older.seq, messageId } }))
        .rejects.toMatchObject({ code: "NOT_FOUND" });
      const execute = (current: typeof turn, toolId: string, toolArgs: unknown) => {
        const registered = flowAgentTools.find((candidate) => candidate.id === toolId)!;
        return registered.execute({
          ...current, toolId, args: toolArgs, toolCallId: "background", stepId: null,
          category: registered.category, mutability: registered.mutability,
        });
      };

      const [first, replay] = await Promise.all([
        execute(turn, "flow.background.propose", args), execute(turn, "flow.background.propose", args),
      ]);
      expect(first.result).toEqual(replay.result);
      const [proposal] = await background.pending("p2");
      expect(first.result).toMatchObject({ id: proposal!.id, projectId: "p2", status: "pending", notified: true });
      expect(proposal!.source).toEqual({ kind: "member", channelId: CH, seq: source.seq, messageId, agentId: "dbg" });
      expect(await background.pending("p1")).toEqual([]);
      expect((await execute(turn, "flow.background.list", {})).result).toMatchObject({ items: [], total: 0 });
      expect((await posted()).filter((event) => event.payload.text.includes(`/memory?backgroundProjectId=p2&proposalId=${proposal!.id}`))).toHaveLength(1);

      await background.review("p2", proposal!.id, "approve", "local-user");
      const opened = await tool(turn, "thread.start", { title: "核对进度表", brief: "核对标识。", projectId: "p2" });
      const sessionId = await threadSession(String(opened.threadId));
      const executor = { sessionId, runId: runtime.sessions.get(sessionId)!.runs.at(-1)!.runId };
      const { items } = await background.list("p2");
      const entryId = items[0]!.id;
      expect((await execute(executor, "flow.background.list", { query: "颜色" })).result)
        .toMatchObject({ items: [{ id: entryId, title: content.title }], total: 1 });
      const read = (await execute(executor, "flow.background.read", { entryId })).result;
      expect(read).toMatchObject({ body: content.body, revision: 1 });
      expect(read && typeof read === "object" && "source" in read ? read.source : undefined)
        .toEqual({ kind: "member" });
      await expect(tool(executor, "flow.background.propose", args)).rejects.toMatchObject({ code: "FORBIDDEN" });

      await endTurn("dbg");
      const nextMessage = await post("回到仓库");
      await o.applier.apply(decision({ messageIds: [nextMessage], action: "answer", agentId: "dbg" }));
      await settle();
      const next = await memberTurn("dbg");
      expect((await execute(next, "flow.background.list", {})).result).toMatchObject({ items: [], total: 0 });
      await expect(tool(next, "flow.background.read", { entryId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      setFlowAgentToolHandler(null);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("recruits contactable colleagues in the active workspace and reuses them on concurrent retries", async () => {
    const messageId = await post("创建两位同事", undefined, "p2");
    await o.applier.apply(decision({ messageIds: [messageId], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    const batch = { batchId: messageId, members: [
      { name: "小青", role: "排查日志", instructions: "先核对事件时间" },
      { name: "小白", role: "核对结果" },
    ] };
    const countBefore = (await ledger.listChannels()).length;
    await expect(tool({ ...turn, runId: "expired" }, "peer.recruit", batch)).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const invalid of [
      { ...batch, members: [] },
      { ...batch, members: [batch.members[0], { ...batch.members[1], permissionTier: "unrestricted" }] },
      { ...batch, members: [batch.members[0], batch.members[0]] },
      { ...batch, members: Array.from({ length: 17 }, (_, i) => ({ name: String(i), role: "验证" })) },
    ]) await expect(tool(turn, "peer.recruit", invalid)).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await ledger.listChannels()).length).toBe(countBefore);

    const [first, replay] = await Promise.all([tool(turn, "peer.recruit", batch), tool(turn, "peer.recruit", batch)]);
    expect(first).toEqual(replay);
    expect(await ledger.listChannels()).toHaveLength(countBefore + 2);
    const contacts = await ledger.listChannels("p2");
    for (const spec of batch.members) {
      const contact = contacts.find((channel) => channel.kind === "direct" && channel.name === spec.name)!;
      const [member] = await ledger.listMembers(contact.id);
      expect(member).toMatchObject(spec);
      expect(first.members).toContainEqual({ agentId: member!.agentId, name: spec.name, directChannelId: contact.id });
      const directory = await tool(turn, "peer.directory", { query: spec.name });
      expect(directory.members).toEqual([expect.objectContaining({ agentId: member!.agentId })]);
    }
    await expect(tool(turn, "peer.recruit", { ...batch, members: [{ ...batch.members[0], role: "其他" }] }))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("updates a peer or itself, routes by the new capabilities and loads changed skills on the next turn", async () => {
    const wakeMember = async (id: string) => {
      const messageId = await post("请核对职责", [id]);
      await o.applier.apply(decision({ messageIds: [messageId], action: "answer", agentId: id }));
      await settle();
      return { ...await memberTurn(id), messageId };
    };
    const previous = await wakeMember("ver");
    const caller = await wakeMember("dbg");
    const capability = { id: "proofread", description: "文案校对" };
    const target = { agentId: "ver" };
    const invalid = [{}, target, { ...target, permissionTier: "unrestricted" }, { ...target, capabilities: [capability, capability] }];
    for (const args of invalid) await expect(tool(caller, "peer.update", args)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(tool(caller, "peer.update", { agentId: "missing", role: "校对" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(tool({ ...caller, runId: "expired" }, "peer.update", { role: "校对" })).rejects.toMatchObject({ code: "FORBIDDEN" });

    await Promise.all([
      tool(caller, "peer.update", { ...target, capabilities: [capability], skillIds: ["synax-builtin/change-digest"] }),
      tool(previous, "peer.update", { role: "文稿编辑", instructions: "先查术语" }),
    ]);
    const changed = (await ledger.listMembers(CH)).find(m => m.agentId === "ver")!;
    expect(changed).toMatchObject({ role: "文稿编辑", instructions: "先查术语", capabilities: [capability] });
    expect((await tool(caller, "peer.directory", { query: "文案校对" })).members)
      .toEqual([expect.objectContaining({ ...target, roleName: "文稿编辑", capabilities: [capability] })]);
    expect(await o.members!.peer.resolveTarget(CH, "dbg", { capability: "proofread" })).toMatchObject(target);
    expect(await o.members!.membersWithCapability(CH, "verify")).not.toContainEqual(expect.objectContaining(target));
    expect((await memberTurn("ver")).sessionId).toBe(previous.sessionId);
    await tool(previous, "flow.post", { text: "收到。", replyTo: [previous.messageId] });
    await endTurn("ver");
    const next = await wakeMember("ver");
    expect(next.sessionId).not.toBe(previous.sessionId);
    expect(runtime.sessions.get(next.sessionId)!.input.config?.skillIds).toContain("synax-builtin/change-digest");

    await tool(next, "peer.update", { capabilities: [], skillIds: [], instructions: "" });
    expect(await o.members!.membersWithCapability(CH, "proofread")).toEqual([]);
    await tool(caller, "peer.update", { ...target, capabilities: [capability] });
    expect(await o.members!.peer.resolveTarget(CH, "dbg", { capability: "proofread" })).toMatchObject(target);
  });

  it("keeps one work and one thread when a message reaches two members", async () => {
    const m1 = await post("把登录页改成深色", ["dbg", "ver"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "ver" }));
    await settle();

    
    const workId = flowWorkId(CH, [m1]);
    expect((await repo.read<FlowWorkRecord>(CH, workKey(workId)))?.ownerAgentId).toBe("dbg");
    const dbgMail = (await o.members!.inbox.get(CH, "dbg")).entries.filter((e) => e.kind === "user_message");
    const verMail = (await o.members!.inbox.get(CH, "ver")).entries.filter((e) => e.kind === "user_message");
    expect(dbgMail.map((e) => [e.messageId, e.workId, e.respondOnly])).toEqual([[m1, workId, undefined]]);
    expect(verMail.map((e) => [e.messageId, e.workId, e.respondOnly, e.takenBy])).toEqual([[m1, workId, true, "阿澈"]]);

    
    const dbgTurn = await memberTurn("dbg");
    const thread = await tool(dbgTurn, "thread.start", { title: "深色", brief: "把登录页改成深色" });
    expect((await repo.getThread(CH, thread.threadId as string))?.workId).toBe(workId);
    expect((await repo.read<FlowWorkRecord>(CH, workKey(workId)))?.threadId).toBe(thread.threadId);

    
    const verTurn = await memberTurn("ver");
    await expect(tool(verTurn, "thread.start", { title: "深色", brief: "把登录页改成深色" }))
      .rejects.toMatchObject({ code: "ALREADY_OWNED" });
    expect((await repo.listThreads(CH)).filter((r) => r.view.title === "深色")).toHaveLength(1);
  });

  it("hands a reply turn to its owner as reply-only, never as a takeover", async () => {
    const m1 = await post("hello");
    await o.applier.apply(decision({ messageIds: [m1], action: "reply", replyKind: "smalltalk", replyText: "在的", agentId: "dbg" }));
    await settle();
    
    const mail = (await o.members!.inbox.get(CH, "dbg")).entries.filter((e) => e.kind === "user_message");
    expect(mail.map((e) => [e.messageId, e.replyOnly, e.respondOnly, e.takenBy])).toEqual([[m1, true, undefined, undefined]]);
    const turn = runtime.submits.find((s) => s.message?.includes(m1))?.message ?? "";
    expect(turn).toContain("本轮必须用 flow.post 回复");
    expect(turn).toContain("需要核实时先用只读工具查询");
    expect(turn).not.toContain("已由");
    await expect(tool(await memberTurn("dbg"), "thread.start", { title: "问候", brief: "尝试从问候开事项", focus: "新范围" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await repo.listThreads(CH)).toEqual([]);
  });

  it("opens the work in the workspace the router named, not the channel default", async () => {
    const m1 = await post("智能客服那边登录页崩了");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg", projectId: "p2" }));
    await settle();

    
    const workId = flowWorkId(CH, [m1]);
    expect((await repo.read<FlowWorkRecord>(CH, workKey(workId)))?.projectId).toBe("p2");
    const turn = await memberTurn("dbg");
    expect(runtime.sessions.get(turn.sessionId)!.runs.at(-1)!.message).toContain("智能客服");

    
    expect(runtime.sessions.get(turn.sessionId)!.input.projectId).toBe("p2");
    const thread = await tool(turn, "thread.start", { title: "登录页崩溃", brief: "修智能客服登录页崩溃" });
    
    expect(thread).toMatchObject({ projectId: "p2", workspace: "智能客服" });
    const record = await repo.getThread(CH, thread.threadId as string);
    expect(record?.projectId).toBe("p2");
    expect(record?.view.projectId).toBe("p2");
    expect(runtime.sessions.get(record!.view.rootSessionId)!.input.projectId).toBe("p2");
  });

  it("delivers a photo and its later explanation together when a busy member becomes available", async () => {
    const route = (messageId: string) => o.applier.apply(decision({ messageIds: [messageId], action: "reply", agentId: "dbg" }));
    const first = await post("进度怎么样？");
    await route(first);
    await settle();
    const turn = await memberTurn("dbg");
    const session = runtime.sessions.get(turn.sessionId)!;
    await tool(turn, "flow.post", { text: "我看一下。", replyTo: [first] });

    const image = { assetId: `asset_${"a".repeat(32)}`, name: "工作区.png", mediaType: "image/png", size: 32 };
    const photo = await post("", undefined, undefined, [image]);
    await route(photo);
    const explanation = "图中的链接应该打开需求详情";
    const note = await post(explanation);
    await route(note);
    expect(session.runs).toHaveLength(1);

    await endTurn("dbg");
    expect(session.runs).toHaveLength(2);
    const combined = session.runs[1]!;
    expect(combined.parts).toEqual([{ type: "image", assetId: image.assetId }]);
    expect(combined.message).toContain(image.name);
    expect(combined.message).toContain(explanation);
    expect(combined.message).toContain(JSON.stringify([photo, note]));
    await tool(await memberTurn("dbg"), "flow.post", { text: "看到了，点图里的链接应当打开需求详情。", replyTo: [photo, note] });
    expect((await posted()).filter((event) => event.payload.replyTo?.includes(photo)).map((event) => event.payload.replyTo)).toEqual([[photo, note]]);
  });

  it("keeps overlapping work refs separate from one another and from reply-only mail", async () => {
    const hold = await post("在吗？");
    await o.applier.apply(decision({ messageIds: [hold], action: "reply", agentId: "dbg" }));
    await settle();

    const fileA = { assetId: `asset_${"a".repeat(32)}`, name: "页面.png", mediaType: "image/png", size: 7 };
    const fileB = { assetId: `asset_${"b".repeat(32)}`, name: "指标.csv", mediaType: "text/csv", size: 17 };
    const originalA = "用户原文 A\n保留这两个空格  和 *星号*";
    const originalB = "用户原文 B";
    const m1 = await post(originalA, undefined, undefined, [fileA]);
    const m2 = await post(originalB, undefined, undefined, [fileB]);
    const greeting = await post("问候消息不属于任何执行事项", undefined, "p3");
    const first: FlowRouteDecisionWithMode = { ...decision({ messageIds: [m1], action: "new_thread", agentId: "dbg", focus: "查布局" }), mode: "goal" };
    const second: FlowRouteDecisionWithMode = { ...decision({ messageIds: [m1, m2], action: "new_thread", agentId: "dbg", focus: "对照指标" }), mode: "super" };
    await o.applier.apply(first);
    await o.applier.apply(second);
    await o.applier.apply(first);
    await o.applier.apply(decision({ messageIds: [greeting], action: "reply", agentId: "dbg" }));
    await endTurn("dbg");

    const workA = flowWorkId(CH, [m1], "查布局");
    const workB = flowWorkId(CH, [m1, m2], "对照指标");
    const turn = await memberTurn("dbg");
    const memberRun = runtime.sessions.get(turn.sessionId)!.runs.at(-1)!;
    expect(memberRun.message).toContain(`workRef ${workA}`);
    expect(memberRun.message).toContain(`workRef ${workB}`);
    expect(memberRun.message).toContain("执行模式：goal");
    expect(memberRun.message).toContain("执行模式：super");
    expect(memberRun.message).not.toContain("本轮只需回应");
    expect(memberRun.message).toContain(JSON.stringify([m1, m2]));
    expect(memberRun.message).not.toContain(greeting);
    const inbox = await o.members!.inbox.get(CH, "dbg");
    expect(inbox.entries.filter((entry) => entry.messageId === m1).map((entry) => entry.workId)).toEqual([workA, workB]);

    const args = { title: "布局", brief: "成员简报", focus: "不能替换已验证范围" };
    await expect(tool(turn, "thread.start", args)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(tool(turn, "thread.start", { ...args, workRef: flowWorkId(CH, [m1, m2, greeting], args.focus) }))
      .rejects.toMatchObject({ code: "VALIDATION" });
    const opened = await tool(turn, "thread.start", { ...args, workRef: workA });
    const exec = runtime.sessions.get(await threadSession(opened.threadId as string))!;
    expect(exec.input).toMatchObject({ mode: "goal", projectId: "p1" });
    expect(exec.runs[0]!.message).toContain(originalA);
    expect(exec.runs[0]!.message).toContain("本次投递关注：查布局");
    expect(exec.runs[0]!.message).not.toContain(originalB);
    expect(exec.runs[0]!.message).not.toContain("问候消息不属于任何执行事项");
    expect(exec.runs[0]!.message).not.toContain(args.focus);
    expect(exec.runs[0]!.parts).toEqual([{ type: "image", assetId: fileA.assetId }]);
    expect(await tool(turn, "thread.start", { ...args, workRef: workA })).toMatchObject({ threadId: opened.threadId });
    const other = await tool(turn, "thread.start", { title: "对照", brief: "结合页面和指标", workRef: workB });
    const otherExec = runtime.sessions.get(await threadSession(other.threadId as string))!;
    expect(otherExec.input.mode).toBe("super");
    expect(otherExec.runs[0]!.message).toContain(originalB);
    expect(otherExec.runs[0]!.parts).toEqual([
      { type: "image", assetId: fileA.assetId },
      { type: "file", assetId: fileB.assetId },
    ]);
  });

  it("forwards the original routed supplement and its file only to the existing executor", async () => {
    const first = await post("查页面");
    await o.applier.apply(decision({ messageIds: [first], action: "new_thread", agentId: "dbg" }));
    await settle();
    const opened = await tool(await memberTurn("dbg"), "thread.start", { title: "页面", brief: "查页面" });
    await endTurn("dbg");
    const threadId = opened.threadId as string;
    const asset = { assetId: `asset_${"e".repeat(32)}`, name: "复现.png", mediaType: "image/png", size: 64 };
    const text = "还有一个问题\n在刷新之后立即出现";
    const supplement = await post(text, undefined, undefined, [asset]);
    await o.applier.apply(decision({ messageIds: [supplement], action: "continue", threadId, focus: "刷新时序" }));
    await settle();
    const turn = await memberTurn("dbg");
    await expect(tool(turn, "thread.start", { title: "新事项", brief: "尝试绕开续接" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await tool(turn, "thread.send", { threadId, text: "一起查刷新问题" });
    const mail = await repo.getMailbox(CH, threadId);
    expect(mail.entries.filter((entry) => entry.sourceUserMessageId === supplement)).toEqual([
      expect.objectContaining({ origin: "agent", text, focus: "刷新时序", attachments: [asset] }),
    ]);
  });

  it.each(["accepted", "declined", "attachment", "manual"])("delivers a correction exactly once (%s)", async (mode) => {
    const accept = mode === "accepted";
    const original = await post("检查登录页");
    await o.applier.apply(decision({ messageIds: [original], action: "new_thread", agentId: "dbg" }));
    await settle();
    const opened = await tool(await memberTurn("dbg"), "thread.start", { title: "登录页", brief: "检查登录页" });
    const threadId = String(opened.threadId);
    const sessionId = await threadSession(threadId);
    const executor = runtime.sessions.get(sessionId)!;
    const live = vi.fn(async () => accept);
    runtime.deliverRunInput = live;
    const text = "项目说错了，是 B";
    if (mode === "manual") executor.runs[0]!.requestId = "work:manual";
    const attachment = { assetId: `asset_${"d".repeat(32)}`, name: "正确的项目.png", mediaType: "image/png", size: 32 };
    const correction = await post(text, undefined, undefined, mode === "attachment" ? [attachment] : undefined);
    const route = decision({ messageIds: [correction], action: "continue", correction: true, threadId });
    await o.applier.apply(route);
    await o.applier.apply(route);
    const accepted = async () => (await events()).filter((event) =>
      event.type === "delivery.accepted" && event.payload.messageIds.includes(correction));
    if (mode === "attachment" || mode === "manual") {
      expect(live).not.toHaveBeenCalled();
    } else {
      expect(live).toHaveBeenCalledTimes(1);
      expect(live).toHaveBeenCalledWith(sessionId, executor.runs[0]!.runId, expect.any(String), expect.stringContaining(text));
    }
    expect(executor.stops).toEqual([]);
    expect(executor.runs).toHaveLength(1);
    expect(await accepted()).toHaveLength(accept ? 1 : 0);
    runtime.finish(sessionId, "completed");
    await settle();
    expect(await accepted()).toHaveLength(1);
    expect(executor.runs).toHaveLength(accept ? 1 : 2);
    if (!accept) expect(executor.runs[1]).toMatchObject({ origin: "agent", message: expect.stringContaining(text) });
  });

  it("lets the user's pick on the message beat the router's read", async () => {
    const m1 = await post("改一下这个接口", undefined, "p3");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg", projectId: "p2" }));
    await settle();

    const turn = await memberTurn("dbg");
    const thread = await tool(turn, "thread.start", { title: "接口", brief: "改接口" });
    expect((await repo.getThread(CH, thread.threadId as string))?.projectId).toBe("p3");
  });

  it("lets a non-manager learn a routing rule, hand work over by message and honor a one-off @ override", async () => {
    const sender = members[2]!;
    const channelId = "direct_reviewer";
    await ledger.createChannel({ channel: { id: channelId, projectId: "p1", kind: "direct", name: sender.name, memberCap: 1 }, members: [sender] });
    const service = new FlowChannelService({ ledger, signals: new FlowSignalBus() });
    const send = async (id: string, text: string, projectId: string, recipient?: string | string[]) => {
      const { messageId } = await service.postMessage(channelId, { clientMessageId: id, text, projectId,
        ...(recipient ? { options: { mentionAgentIds: Array.isArray(recipient) ? recipient : [recipient] } } : {}) });
      await o.applier.apply({ ...decision({ action: "answer", agentId: sender.agentId, messageIds: [messageId] }), channelId });
      await settle();
      const { sessionId } = (await o.members!.sessions.get(channelId, sender.agentId))!;
      return { sessionId, runId: runtime.sessions.get(sessionId)!.runs.at(-1)!.runId, messageId };
    };
    const text = "记住，以后结算问题都交给老砚修复。";
    const teaching = await send("teach", text, "p1");
    const directory = await tool(teaching, "peer.directory", { query: "排障" });
    expect(directory.members).toEqual([expect.objectContaining({ agentId: "dbg" })]);
    const save = { action: "save", sourceMessageId: teaching.messageId, assignment: { when: "结算", agentId: "ver" } };
    const stored = await tool(teaching, "peer.rules", save);
    expect(stored.rules).toEqual([expect.objectContaining({ text })]);
    expect(await tool(teaching, "peer.rules", save)).toEqual(stored);
    await tool(teaching, "flow.post", { text: "记住了。", replyTo: [teaching.messageId] });
    runtime.finish(teaching.sessionId, "completed");
    await settle();

    const first = await send("auto", "修复结算的小数误差", "p2");
    expect(first.sessionId).not.toBe(teaching.sessionId);
    expect(await runtime.readMarker(first.sessionId)).toMatchObject({ collaborationRules: [text], dispatchOnly: true });
    await expect(tool(first, "peer.rules", save)).rejects.toThrow(/本轮/);
    const start = { title: "结算", brief: "修复并验证金额" };
    
    await expect(tool(first, "thread.start", { ...start, to: { agentId: "dbg" } })).rejects.toThrow(/互相通信/);
    expect(await tool(first, "peer.tell", { to: { agentId: "ver" }, text: "修复结算的小数误差，验收金额复算一致" })).toMatchObject({ to: "ver" });
    expect(await repo.listThreads(channelId)).toHaveLength(0);
    await tool(first, "flow.post", { text: "已交代给老砚。", replyTo: [first.messageId] });
    runtime.finish(first.sessionId, "completed");
    await settle();

    const once = await send("once", "仅限本次，由 @阿澈 修复结算", "p2", "dbg");
    await expect(tool(once, "peer.rules", { action: "save", sourceMessageId: once.messageId })).rejects.toThrow(/本次指定/);
    expect(await tool(once, "peer.tell", { to: { agentId: "dbg" }, text: "这次由你修复结算，验收金额复算一致" })).toMatchObject({ to: "dbg" });
    expect(await tool(once, "peer.rules", { action: "list" })).toEqual(stored);
    await tool(once, "flow.post", { text: "这次已交代给阿澈。", replyTo: [once.messageId] });
    runtime.finish(once.sessionId, "completed");
    await settle();
    const consult = await send("consult", "先问 @老砚 数据口径，再按原分工修复结算", "p2", "ver");
    expect(await tool(consult, "peer.ask", { to: { agentId: "ver" }, question: "数据口径是什么？" })).toHaveProperty("correlationId");
    expect(await tool(consult, "peer.tell", { to: { agentId: "ver" }, text: "按原分工修复结算" })).toMatchObject({ to: "ver" });
    await tool(consult, "flow.post", { text: "已按原分工交代。", replyTo: [consult.messageId] });
    runtime.finish(consult.sessionId, "completed");
    await settle();
    const pair = await send("pair", "这次请 @老砚 和 @阿澈 一起修复结算", "p2", ["ver", "dbg"]);
    expect(await tool(pair, "peer.tell", { to: { agentId: "ver" }, text: "一起修复结算，验收金额复算一致" })).toMatchObject({ to: "ver" });
    expect(await tool(pair, "peer.tell", { to: { agentId: "dbg" }, text: "一起修复结算，验收金额复算一致" })).toMatchObject({ to: "dbg" });
    await tool(pair, "flow.post", { text: "两位都收到任务了。", replyTo: [pair.messageId] });
    runtime.finish(pair.sessionId, "completed");
    await settle();
    const forget = await send("forget", "忘记之前的结算派工规则", "p1");
    const [{ id }] = stored.rules as Array<{ id: string }>;
    expect(await tool(forget, "peer.rules", { action: "forget", sourceMessageId: forget.messageId, ruleId: id })).toEqual({ rules: [] });
  });

  it("keeps a specialist's work on the specialist's own plate", async () => {
    const channelId = "direct_accessibility";
    const contact = { agentId: "audit", name: "小林", role: "无障碍评估", instructions: "评估读屏体验，向项目经理汇报。", hue: 12, joinedSeq: 1 };
    await ledger.createChannel({ channel: { id: channelId, projectId: "p1", kind: "direct", name: contact.name, memberCap: 1 }, members: [contact] });
    const service = new FlowChannelService({ ledger, signals: new FlowSignalBus() });
    const { messageId } = await service.postMessage(channelId, { clientMessageId: "audit", text: "按刚约定的读屏目标办", projectId: "p2" });
    await o.applier.apply({ ...decision({ action: "new_thread", agentId: contact.agentId, messageIds: [messageId] }), channelId, source: "model" });
    await settle();
    const { sessionId } = (await o.members!.sessions.get(channelId, contact.agentId))!;
    const turn = { sessionId, runId: runtime.sessions.get(sessionId)!.runs.at(-1)!.runId };
    const task = { title: "读屏评估", brief: "验证读屏顺序" };
    
    await expect(tool(turn, "thread.start", { ...task, to: { agentId: contact.agentId } })).rejects.toThrow(/互相通信/);
    expect(await tool(turn, "thread.start", task)).toMatchObject({ ownerAgentId: contact.agentId, projectId: "p2" });
  });
  it.each(["capability", "written duties"])("hands a direct-chat repair to the specialist by message instead of planting an item (%s)", async (source) => {
    const manager = {
      agentId: "pm", name: "项目经理", hue: 30, joinedSeq: 1,
      ...(source === "capability"
        ? { role: "统筹", capabilities: [{ id: "dispatch", description: "把工作分给有能力的同事并跟进" }] }
        : { role: "", instructions: "你的任务就是做统筹和项目经理，所有的 bot 成员都要向你汇报工作，你只向我汇报工作" }),
    };
    const channelId = "direct_pm";
    await ledger.createChannel({ channel: { id: channelId, projectId: "p1", kind: "direct", name: manager.name, memberCap: 1 }, members: [manager] });
    const file = { assetId: `asset_${"c".repeat(32)}`, name: "截图.png", mediaType: "image/png", size: 1024, projectId: "p2" };
    const text = "按照截图修复 UKPP 需求的 bug";
    const service = new FlowChannelService({ ledger, signals: new FlowSignalBus() });
    const { messageId } = await service.postMessage(channelId, { text, clientMessageId: "fix", projectId: "p2", attachments: [file] });
    await o.applier.apply({ ...decision({ action: "new_thread", agentId: "pm", messageIds: [messageId], projectId: "wrong" }), channelId });
    await settle();
    const member = (await o.members!.sessions.get(channelId, "pm"))!;
    const session = runtime.sessions.get(member.sessionId)!;
    expect(session.input.projectId).toBe("p2");
    expect(session.runs[0]?.message).toContain(text);
    expect(await runtime.readMarker(member.sessionId)).toMatchObject({ dispatchOnly: true, dispatchPeers: expect.arrayContaining([expect.stringContaining("dbg")]) });
    const turn = { sessionId: member.sessionId, runId: session.runs.at(-1)!.runId };
    const args = { title: "结算修复", brief: "按截图修复并验证新单" };
    
    await expect(tool(turn, "thread.start", args)).rejects.toThrow(/不该由你自己做/);
    await expect(tool(turn, "thread.start", { ...args, to: { capability: "fix" } })).rejects.toThrow(/互相通信/);
    await expect(tool(turn, "flow.post", { text: "我自己处理好了。", replyTo: [messageId] })).rejects.toThrow(/peer\.tell/);
    
    expect(await tool(turn, "peer.tell", { to: { capability: "fix" }, text: `${text}；验收：同一笔新单复算结果与结算规则一致` }))
      .toMatchObject({ to: "dbg" });
    expect(await repo.listThreads(channelId)).toHaveLength(0);
    
    const containers = (await ledger.listChannels()).filter((channel) => channel.id.startsWith("flw_ct_"));
    expect(containers.length).toBeGreaterThan(0);
    const container = containers[containers.length - 1]!;
    expect((await o.members!.inbox.get(container.id, "dbg")).entries).toContainEqual(expect.objectContaining({
      kind: "peer_inform", fromAgentId: "pm", text: expect.stringContaining("UKPP"),
    }));
    expect((await ledger.read({ channelId: container.id })).events).toContainEqual(expect.objectContaining({
      type: "message.posted",
      actor: expect.objectContaining({ kind: "agent", agentId: "pm" }),
      payload: expect.objectContaining({ peer: expect.objectContaining({ kind: "inform", to: "dbg" }) }),
    }));
    await tool(turn, "flow.post", { text: "已经交代给阿澈，验收后回你。", replyTo: [messageId] });
    runtime.finish(member.sessionId, "completed");
    await settle();
    expect(session.runs.at(-1)?.requestId).not.toMatch(/:dispatch$/);
  });

  it("honors the user stopping a thread that still lists acceptance items", async () => {
    const first = await post("检查页面");
    await o.applier.apply(decision({ messageIds: [first], action: "new_thread", agentId: "dbg" }));
    await settle();
    const member = await memberTurn("dbg");
    const opened = await tool(member, "thread.start", { title: "页面", brief: "验收：检查窄栏截图" });
    const id = String(opened.threadId);
    const session = runtime.sessions.get(await threadSession(id))!;
    
    expect(session.stops).toHaveLength(0);
    const stop = await post("停止");
    await o.applier.apply(decision({ messageIds: [stop], action: "control", control: "stop", threadId: id }));
    await settle();
    expect(session.stops).toHaveLength(1);
    expect(session.runs).toHaveLength(1);
    expect((await o.members!.inbox.get(CH, "dbg")).entries.filter(entry => entry.kind === "thread_blocked").every(entry => entry.replyOnly && !entry.recoverWork)).toBe(true);
  });

  it.each([false, true])("hands an old self-owned item to a colleague before delivering the corrected goal (stopFirst=%s)", async (stopFirst) => {
    const id = "dm_old_owner";
    const member = { agentId: "former_builder", name: "阿林", role: "实现", hue: 1, joinedSeq: 0, capabilities: [{ id: "build", description: "按需求实现功能或修改代码" }] };
    await ledger.createChannel({ channel: { id, projectId: "p1", kind: "direct", name: member.name, memberCap: 1 }, members: [member] });
    const service = new FlowChannelService({ ledger, signals: new FlowSignalBus() });
    const initial = await service.postMessage(id, { text: "修改折叠", clientMessageId: "original", projectId: "p2" });
    await o.applier.apply({ ...decision({ action: "new_thread", agentId: member.agentId, messageIds: [initial.messageId] }), channelId: id });
    await settle();
    const currentTurn = async (room: string, agent: string) => {
      const { sessionId } = (await o.members!.sessions.get(room, agent))!;
      return { sessionId, runId: runtime.sessions.get(sessionId)!.runs.at(-1)!.runId };
    };
    const first = await currentTurn(id, member.agentId);
    const opened = await tool(first, "thread.start", { title: "回复折叠", brief: "修改折叠" });
    const itemId = String(opened.threadId);
    const old = (await repo.getThread(id, itemId))!;
    await tool(first, "flow.post", { text: "已接手。", replyTo: [initial.messageId] });
    runtime.finish(first.sessionId, "completed");
    await settle();
    await ledger.putMember(id, { ...member, instructions: "你负责统筹，安排同事执行。" });
    const text = "反了，你要按那个目标去做。";
    const corrected = await service.postMessage(id, { text, clientMessageId: "corrected", replyToThreadId: itemId, projectId: "p2" });
    const route = { ...decision({ action: "continue", threadId: itemId, correction: true, stopFirst, messageIds: [corrected.messageId] }), channelId: id };
    await o.applier.apply(route);
    await o.applier.apply(route);
    await o.reconcileNow();
    await settle();
    expect(runtime.sessions.get(old.view.rootSessionId)!.runs.filter(r => r.message?.includes(text))).toHaveLength(0);
    const manager = await currentTurn(id, member.agentId);
    expect(await runtime.readMarker(manager.sessionId)).toMatchObject({ dispatchOnly: true });
    await expect(tool(manager, "thread.send", { threadId: itemId, text })).rejects.toThrow(/交接/);
    await expect(tool(manager, "thread.start", { title: "重新开工", brief: text })).rejects.toThrow(/交接/);
    await tool(manager, "thread.handoff", { threadId: itemId, to: { agentId: "dbg" }, reason: "请研发接手", note: text });
    await settle();
    const specialist = await currentTurn((await memberDirectId("dbg"))!, "dbg");
    await tool(specialist, "thread.handoff.accept", { threadId: itemId });
    await o.reconcileNow();
    await settle();
    const updated = (await repo.getThread(id, itemId))!;
    expect(updated.view).toMatchObject({ ownerAgentId: "dbg", id: itemId, projectId: "p2" });
    expect(updated.memberAgent?.requestedBy).toEqual({ agentId: member.agentId, channelId: id });
    expect(updated.view.rootSessionId).not.toBe(old.view.rootSessionId);
    expect((await repo.getMailbox(id, itemId)).entries.filter(e => e.messageId === corrected.messageId)).toHaveLength(1);
    expect(runtime.sessions.get(updated.view.rootSessionId)!.runs.some(r => r.message?.includes(text))).toBe(true);
    expect((await ledger.read({ channelId: id })).events).toContainEqual(expect.objectContaining({
      type: "delivery.accepted", payload: expect.objectContaining({ threadId: itemId, messageIds: [corrected.messageId] }),
    }));
  });

  it("keeps a coordinator from opening an item on a colleague's plate", async () => {
    const channelId = "recovery_manager";
    const manager = { agentId: "pm", name: "项目经理", role: "统筹", hue: 30, joinedSeq: 1 };
    await ledger.createChannel({ channel: { id: channelId, projectId: "p1", kind: "direct", name: manager.name, memberCap: 1 }, members: [manager] });
    const service = new FlowChannelService({ ledger, signals: new FlowSignalBus() });
    const { messageId } = await service.postMessage(channelId, { text: "检查页面实际显示", clientMessageId: "visual" });
    await o.applier.apply({ ...decision({ action: "new_thread", agentId: "pm", messageIds: [messageId] }), channelId });
    await settle();
    const { sessionId } = (await o.members!.sessions.get(channelId, "pm"))!;
    const managerSession = runtime.sessions.get(sessionId)!;
    const turn = { sessionId, runId: managerSession.runs.at(-1)!.runId };
    await expect(tool(turn, "thread.start", { title: "视觉核对", brief: "核对窄栏", to: { agentId: "dbg" } })).rejects.toThrow(/互相通信/);
    await expect(tool(turn, "thread.start", { title: "视觉核对", brief: "核对窄栏" })).rejects.toThrow(/不该由你自己做/);
    expect(await repo.listThreads(channelId)).toHaveLength(0);
    expect(await tool(turn, "peer.tell", { to: { agentId: "dbg" }, text: "核对窄栏实际显示" })).toMatchObject({ to: "dbg" });
    await tool(turn, "flow.post", { text: "已经交代给阿澈核对。", replyTo: [messageId] });
    runtime.finish(sessionId, "completed");
    await settle();
    expect(managerSession.runs.at(-1)?.requestId).not.toMatch(/:dispatch$/);
  });
  it("recovers a pending reservation from an older default-workspace session in the chosen workspace", async () => {
    await o.members!.handToMember(CH, "dbg", [{ messageId: "legacy", text: "修复", at: new Date().toISOString() }]);
    await settle();
    const { sessionId } = await holdMemberBatch("dbg", 0);
    runtime.sessions.get(sessionId)!.runs.length = 0;
    await repo.mutate<FlowMemberInbox>(CH, memberInboxKey("dbg"), (box) => ({
      ...box!, entries: box!.entries.map((entry) => ({ ...entry, projectId: "p2" })),
    }));
    o.members!.wake(CH, "dbg");
    await settle();
    const current = await memberTurn("dbg");
    expect(current.sessionId).not.toBe(sessionId);
    expect(runtime.sessions.get(current.sessionId)!.input.projectId).toBe("p2");
    expect(runtime.sessions.get(sessionId)!.runs).toHaveLength(0);
  });

  it("rotates the member session between queued workspaces without mixing their inputs", async () => {
    for (const [projectId, messageId] of [["p1", "one"], ["p2", "two"], ["p3", "three"]] as const) {
      await o.members!.handToMember(CH, "dbg", [{ messageId, text: messageId, at: new Date().toISOString() }], { projectId });
      await settle();
    }
    await endTurn("dbg");
    const second = runtime.sessions.get((await memberTurn("dbg")).sessionId)!;
    expect(second.input.projectId).toBe("p2");
    expect(second.runs[0]!.message).toContain("two");
    expect(second.runs[0]!.message).not.toContain("three");
    await endTurn("dbg");
    const third = runtime.sessions.get((await memberTurn("dbg")).sessionId)!;
    expect(third.input.projectId).toBe("p3");
    expect(third.runs[0]!.message).toContain("three");
  });

  it("runs a member's own session and the threads it opens in the mode it pins", async () => {
    
    await ledger.putMember(CH, { ...members[1]!, mode: "super" });
    const m1 = await post("把登录页改成深色");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "ver" }));
    await settle();

    const turn = await memberTurn("ver");
    expect(runtime.sessions.get(turn.sessionId)!.input.config?.mode).toBe("super");

    const thread = await tool(turn, "thread.start", { title: "深色", brief: "把登录页改成深色" });
    const record = await repo.getThread(CH, thread.threadId as string);
    expect(record?.view.mode).toBe("super");
    expect(runtime.sessions.get(record!.view.rootSessionId)!.input.mode).toBe("super");
  });

  it("opens a member's thread as chat when the member follows routing", async () => {
    const m1 = await post("把登录页改成深色");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();

    const turn = await memberTurn("dbg");
    const thread = await tool(turn, "thread.start", { title: "深色", brief: "把登录页改成深色" });
    const record = await repo.getThread(CH, thread.threadId as string);
    expect(record?.view.mode).toBe("chat");
    expect(runtime.sessions.get(record!.view.rootSessionId)!.input.mode).toBe("chat");
  });

  it("gives the user's files to the member that takes over, and to the executor it opens", async () => {
    const withFile = (): FlowMessageAttachment[] => [{ assetId: `asset_${"b".repeat(32)}`, name: "截图.png", mediaType: "image/png", size: 2048 }];
    const [file] = withFile();
    const m1 = await post("这个改动发上去之后，前端变成这样了", undefined, undefined, withFile());
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();

    
    const turn = await memberTurn("dbg");
    const memberRun = runtime.sessions.get(turn.sessionId)!.runs.at(-1)!;
    expect(memberRun.parts).toEqual([{ type: "image", assetId: file!.assetId }]);
    expect(memberRun.message).toContain("[附件] 截图.png");

    
    const thread = await tool(turn, "thread.start", { title: "前端变形", brief: "按用户给的截图修前端布局" });
    const exec = runtime.sessions.get(await threadSession(thread.threadId as string))!;
    expect(exec.runs[0]!.parts).toEqual([{ type: "image", assetId: file!.assetId }]);
    expect(exec.runs[0]!.message).toContain("[附件] 截图.png");
  });

  it("keeps the user's files when a new execution session takes the thread over", async () => {
    const assetId = `asset_${"c".repeat(32)}`;
    const m1 = await post("按这张截图修", undefined, undefined, [{ assetId, name: "截图.png", mediaType: "image/png", size: 2048 }]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "rev" }));
    await settle();
    const t = await tool(await memberTurn("rev"), "thread.start", { title: "布局", brief: "按截图修布局" });
    const threadId = t.threadId as string;
    const oldSession = await threadSession(threadId);
    runtime.contextRatios.set(oldSession, 0.8);
    await executorDelivers(threadId, { outcome: "partial", conclusion: "看了一半，上下文快满了。" }, TRANSCRIPT, false);

    const record = (await repo.getThread(CH, threadId))!;
    expect(record.view.rootSessionId).not.toBe(oldSession);
    
    const fresh = runtime.sessions.get(record.view.rootSessionId)!;
    expect(fresh.runs[0]!.parts).toEqual([{ type: "image", assetId }]);
    expect(fresh.runs[0]!.message).toContain("[附件] 截图.png");
    
    expect(fresh.runs[0]!.message).toContain(`截图.png（${assetId}）`);
  });

  it("keeps the file off a thread that runs in another workspace, where the asset cannot be read", async () => {
    const assetId = `asset_${"d".repeat(32)}`;
    const m1 = await post("按截图改智能客服", undefined, undefined, [{ assetId, name: "截图.png", mediaType: "image/png", size: 2048 }]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg", projectId: "p2" }));
    await settle();

    
    const turn = await memberTurn("dbg");
    expect(runtime.sessions.get(turn.sessionId)!.runs.at(-1)!.parts).toBeUndefined();

    
    const thread = await tool(turn, "thread.start", { title: "登录页", brief: "修 p2 登录页" });
    const record = (await repo.getThread(CH, thread.threadId as string))!;
    expect(record.projectId).toBe("p2");
    expect(record.attachments).toBeUndefined();
    expect(runtime.sessions.get(record.view.rootSessionId)!.runs[0]!.parts).toBeUndefined();
    const input = runtime.sessions.get(record.view.rootSessionId)!.runs[0]!.message;
    expect(input).toContain("当前工作区无法读取这些附件：截图.png");
    expect(input).not.toContain(assetId);
  });

  it("keeps the channel default when nothing names a workspace", async () => {
    const m1 = await post("改一下登录页");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();

    const turn = await memberTurn("dbg");
    expect(runtime.sessions.get(turn.sessionId)!.runs.at(-1)!.message).not.toContain("· 工作区");
    const thread = await tool(turn, "thread.start", { title: "登录页", brief: "改登录页" });
    expect((await repo.getThread(CH, thread.threadId as string))?.projectId).toBe("p1");
  });

  it("refuses a workspace nothing answers for instead of running the thread in the channel default", async () => {
    workspaceDirs = (projectId) => (projectId === "p1" ? "/repo" : null);
    const m1 = await post("改一下登录页");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();

    const turn = await memberTurn("dbg");
    await expect(tool(turn, "thread.start", { title: "登录页", brief: "改登录页", projectId: "pGone" }))
      .rejects.toMatchObject({ code: "VALIDATION" });
    
    expect((await repo.listThreads(CH)).filter((r) => r.view.title === "登录页")).toHaveLength(0);
  });

  it.each(["auto", "unrestricted"] as const)("uses only the %s conversation tier for reviewer and executor", async (permissionTier) => {
    await ledger.putMember(CH, { ...members[2]!, permissionTier });
    const m1 = await post("帮我看看这次改动");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "rev" }));
    await settle();
    const turn = await memberTurn("rev");
    const t = await tool(turn, "thread.start", { title: "评审", brief: "审一下改动" });
    for (const id of [turn.sessionId, await threadSession(t.threadId as string)]) {
      const input = runtime.sessions.get(id)!.input;
      expect(input.config?.permissionTier).toBe(permissionTier);
      expect(input.config).not.toHaveProperty("permissionOverrides");
      expect(input.metadata.flow).not.toHaveProperty("hiddenTools");
    }
  });

  it("keeps the owner after a done+changed delivery and does not auto-handoff to verify (§18.1 1, 12, §18.3)", async () => {
    const m1 = await post("登录后偶发白屏");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();

    
    const turn = await memberTurn("dbg");
    const memberRun = runtime.sessions.get(turn.sessionId)!.runs.at(-1)!;
    expect(memberRun.origin).toBe("agent");
    expect(memberRun.message).toContain("登录后偶发白屏");

    
    const thread = await tool(turn, "thread.start", { title: "登录后白屏", brief: "复现登录后白屏，定位根因并补回归测试。" });
    await tool(turn, "flow.post", { text: "我先复现一下，开了事项排查。", replyTo: [m1], commit: { text: "修好登录白屏", threadIds: [thread.threadId] } });
    await endTurn("dbg");

    
    const threadId = thread.threadId as string;
    const execSession = await threadSession(threadId);
    expect((runtime.sessions.get(execSession)!.input.metadata as { flow: { role: string } }).flow.role).toBe("executor");
    const runId = await executorDelivers(threadId, {
      outcome: "done",
      conclusion: "token 刷新失败时 user 为空，Layout 解构崩溃；已加兜底。",
      changes: [{ path: "src/auth/AuthProvider.tsx", summary: "空用户兜底" }],
      checks: [{ id: "regression-test", command: "vitest run AuthProvider", status: "passed" }],
    });

    const record = (await repo.getThread(CH, threadId))!;
    expect(record.view.ownerAgentId).toBe("dbg");
    expect(record.view.handoffs ?? []).toEqual([]);
    expect(runtime.sessions.get(record.view.rootSessionId)!.input.metadata).toMatchObject({
      flow: { role: "executor", memberName: "阿澈" },
    });
    const card = (await events()).filter((e) => e.type === "card.posted" || e.type === "card.updated").map((e) => (e as Extract<FlowEvent, { type: "card.posted" }>).payload.card).filter((c) => c.kind === "handoff").at(-1);
    expect(card).toBeUndefined();
    const dbgBoard = await o.members!.board(CH, "dbg");
    expect(dbgBoard.commitments.find((c) => c.text === "修好登录白屏")?.state).toBe("open");
    expect((await o.members!.board(CH, "ver")).commitments.find((c) => c.text === "修好登录白屏")).toBeUndefined();

    expect(await repo.read<FlowThreadResult>(CH, resultKey(threadId, runId))).toMatchObject({ outcome: "done" });
    expect(await o.threadDetail(threadId, runId)).toMatchObject({ resultSessionId: execSession });
    expect(await repo.getCard(CH, `result:${threadId}:${runId}`)).toBeNull();

    
    for (const e of await posted())
      if (e.actor.kind === "agent") expect(ngramContainment(e.payload.text, TRANSCRIPT), e.payload.text).toBeLessThan(0.3);
    
    const inspected = JSON.stringify(await o.members!.inspect(CH, threadId));
    expect(ngramContainment(inspected, TRANSCRIPT)).toBeLessThan(0.3);
    const inbox = JSON.stringify(await o.members!.inbox.get(CH, "dbg"));
    expect(ngramContainment(inbox, TRANSCRIPT)).toBeLessThan(0.3);
  });

  it("does not auto-return or open a new item when verification fails", async () => {
    const m1 = await post("请验证这次修复");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "ver" }));
    await settle();
    const turn = await memberTurn("ver");
    const thread = await tool(turn, "thread.start", { title: "验证修复", brief: "按验收跑检查" });
    await endTurn("ver");
    const threadId = thread.threadId as string;
    const before = (await repo.listThreads(CH)).length;
    await executorDelivers(threadId, {
      outcome: "failed",
      conclusion: "回归失败",
      checks: [{ id: "check", command: "vitest run", status: "failed" }],
    });
    const record = (await repo.getThread(CH, threadId))!;
    expect(record.view.ownerAgentId).toBe("ver");
    expect(record.view.handoffs ?? []).toEqual([]);
    expect((await repo.listThreads(CH)).length).toBe(before);
  });

  it("posts the member's own answer when a woken member does not call flow.post (§18.1 2)", async () => {
    const m1 = await post("帮我看下这个报错");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    await endTurn("dbg");
    const answer = (await posted()).find((e) => e.actor.kind === "agent" && e.payload.replyTo?.includes(m1));
    expect(answer?.payload.text).toBe("done");
    expect((await o.members!.board(CH, "dbg")).unanswered.map((m) => m.messageId)).not.toContain(m1);
  });

  it("keeps a long fallback reply expandable and refuses an unevidenced fallback completion claim", async () => {
    const first = await post("给我一个排查清单");
    await o.applier.apply(decision({ messageIds: [first], action: "answer", agentId: "rev" }));
    await settle();
    const member = await memberTurn("rev");
    const answer = "1. 查看错误日志。\n2. 核对版本，参见 [记录](https://example.com/log)。\n3. 重跑校验。";
    runtime.finish(member.sessionId, "completed", answer);
    await settle();
    const fallback = (await posted()).find((event) => event.payload.replyTo?.includes(first))?.payload;
    expect(fallback?.text).toBe(answer);
    expect(fallback?.detail).toBeUndefined();

    const second = await post("这个修复做完了吗？");
    await o.applier.apply(decision({ messageIds: [second], action: "answer", agentId: "rev" }));
    await settle();
    const next = await memberTurn("rev");
    runtime.finish(next.sessionId, "completed", "修复已完成，所有测试均已通过。");
    await settle();
    const replies = (await posted()).filter((event) => event.payload.replyTo?.includes(second));
    expect(replies).toHaveLength(1);
    expect(replies[0]?.actor.kind).toBe("system");
    expect(replies[0]?.payload.text).toBe("柚子 暂时没有可核实的执行结果。");
  });

  it("restores a pending verification from an older executor mailbox when the work resumes", async () => {
    const m = await post("继续侧栏事项");
    await o.applier.apply(decision({ messageIds: [m], action: "answer", agentId: "rev" }));
    await settle();
    const { threadId: id } = await tool(await memberTurn("rev"), "thread.start", { title: "侧栏", brief: "调整侧栏" });
    const threadId = String(id);
    await repo.updateThread(CH, threadId, record => {
      const { acceptance: _legacy, ...stored } = record;
      return stored;
    });
    await repo.updateMailbox(CH, threadId, box => appendEntries(box, [{ messageId: "legacy-visual", text: "验收：浏览器中核对三种布局", origin: "agent", at: new Date().toISOString() }]));
    const restored = (await repo.restoreAcceptance(CH, (await repo.getThread(CH, threadId))!))!;
    const [check] = restored.acceptance!;
    expect(check!.label).toBe("浏览器中核对三种布局");
    
    const result = await seedResult(threadId, {
      outcome: "done", conclusion: "只完成了代码",
      checks: [{ id: check!.id, command: "打开浏览器", status: "failed" }],
    });
    expect(result).toMatchObject({ outcome: "partial", unpassedChecks: [check!.id] });
  });


  it("refuses an older completed run as evidence after its executor has started another turn", async () => {
    const message = await post("检查登录页");
    await o.applier.apply(decision({ messageIds: [message], action: "answer", agentId: "rev" }));
    await settle();
    const manager = await memberTurn("rev");
    const { threadId: id } = await tool(manager, "thread.start", { title: "检查登录", brief: "检查登录表单" });
    const threadId = String(id);
    await tool(manager, "flow.post", { text: "正在检查。", replyTo: [message] });
    await endTurn("rev");
    const runId = await executorDelivers(threadId, { outcome: "done", conclusion: "登录表单验证通过。" });
    const reporter = await memberTurn("rev");
    runtime.userRun(await threadSession(threadId));
    await expect(tool(reporter, "flow.post", {
      text: "收工了。", evidence: [{ kind: "result", threadId, runId }],
    })).rejects.toMatchObject({ code: "REFERENCE" });
    await expect(tool(reporter, "thread.close", { threadId })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("reassesses the remaining checks after the user explicitly waives a named criterion", async () => {
    const original = await post("核对导航");
    await o.applier.apply(decision({ messageIds: [original], action: "answer", agentId: "rev" }));
    await settle();
    const opened = await tool(await memberTurn("rev"), "thread.start", {
      title: "导航", brief: "验证导航",
      clarification: { goal: "导航可用", problem: "目标不明", sharpenedPrompt: "确认两个场景", acceptanceCriteria: ["窄屏外观", "链接目标"] },
    });
    const threadId = String(opened.threadId);
    const sessionId = await threadSession(threadId);
    const session = runtime.sessions.get(sessionId)!;
    const [visual, link] = (await repo.getThread(CH, threadId))!.acceptance!;
    const submit = (checks: Record<string, unknown>[]) => seedResult(threadId, { outcome: "done", conclusion: "核对导航结果", checks });
    
    const failedBoth = [
      { id: visual!.id, command: "看窄屏", status: "failed" },
      { id: link!.id, command: "点链接", status: "failed" },
    ];
    expect(await submit(failedBoth)).toMatchObject({ outcome: "partial", unpassedChecks: [visual!.id, link!.id] });
    runtime.finish(sessionId, "completed");
    await settle();
    const direct = "acceptance_user_dm";
    await ledger.createChannel({ channel: { id: direct, kind: "direct", name: "验收", projectId: "p1", memberCap: 1 }, members: [members[0]!] });
    await repo.mutate<string>(direct, delegatedThreadKey(threadId), () => CH);
    const { messageId } = await new FlowChannelService({ ledger, signals: new FlowSignalBus() }).postMessage(direct, {
      clientMessageId: "waive-visual", replyToThreadId: threadId, text: "跳过验收 窄屏外观",
    });
    await o.applier.apply({ ...decision({ messageIds: [messageId], action: "continue", threadId }), channelId: direct });
    await settle();
    
    expect(await submit(failedBoth)).toMatchObject({ outcome: "partial", unpassedChecks: [link!.id] });
    expect(await submit([{ id: link!.id, command: "打开链接", status: "passed", outputTail: "到达目标详情页" }]))
      .toMatchObject({ outcome: "done" });
    expect((await repo.getThread(CH, threadId))!.acceptance![0]).toMatchObject({ waivedByMessageId: messageId });
  });

  it.each(["failed", "skipped"] as const)("treats a %s required check as partial and rejects false evidence", async (status) => {
    const messageId = await post("修复后执行回归检查");
    await o.applier.apply(decision({ messageIds: [messageId], action: "answer", agentId: "dbg" }));
    await settle();
    const owner = await memberTurn("dbg");
    const { threadId: id } = await tool(owner, "thread.start", { title: "回归修复", brief: "执行并报告回归检查" });
    const threadId = id as string;
    await tool(owner, "flow.post", { text: "开始检查。", replyTo: [messageId], commit: { text: "报告回归检查", threadIds: [threadId] } });
    await endTurn("dbg");

    const sessionId = await threadSession(threadId);
    const runId = runtime.sessions.get(sessionId)!.runs.at(-1)!.runId;
    const checks = [
      { id: "regression-test", command: "vitest run regression", status: "passed" },
      { id: "regression-test", command: "vitest run regression", status },
    ];
    const resultRef = { threadId, runId, kind: "result" };
    const report = {
      outcome: "done", conclusion: "修复已完成。",
      checks,
      detail: { title: "排查记录", body: "1. 分析日志。\n2. 查看各环境的复现结果。" },
      references: [
        { kind: "source", label: "部署文档", target: "https://example.com/docs" },
        { kind: "artifact", label: "回归日志", target: "reports/regression.log#L12" },
      ],
    };
    
    await expect(seedResult(threadId, report)).resolves.toMatchObject({
      outcome: "partial", unpassedChecks: ["regression-test"],
    });
    runtime.finish(sessionId, "completed");
    await settle();

    const settlement = await memberTurn("dbg");
    await expect(tool(settlement, "flow.post", { text: "引用检查。", evidence: [
      { ...resultRef, kind: "check", ref: "made-up" },
    ] })).rejects.toMatchObject({ code: "REFERENCE" });
    await expect(tool(settlement, "flow.post", { text: "引用结果。", evidence: [
      { threadId, kind: "result" },
    ] })).rejects.toMatchObject({ code: "REFERENCE" });
    await expect(tool(settlement, "flow.post", { text: "修复已完成。", evidence: [resultRef] })).rejects.toMatchObject({ code: "REFERENCE" });
    const commitment = (await o.members!.board(CH, "dbg")).commitments.find((item) => item.text === "报告回归检查");
    expect(commitment?.state).toBe("open");
    await expect(tool(settlement, "flow.post", {
      text: "给你更新。", commit: { done: commitment!.id }, evidence: [resultRef],
    })).rejects.toMatchObject({ code: "REFERENCE" });
    await expect(tool(settlement, "thread.close", { threadId })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(tool(settlement, "flow.post", { text: "改好了，收工了。", evidence: [resultRef] })).rejects.toMatchObject({ code: "REFERENCE" });
    expect((await repo.getThread(CH, threadId))?.view).toMatchObject({ status: "waiting", reason: expect.stringContaining("待验") });
    expect((await o.members!.board(CH, "dbg")).commitments.find((item) => item.id === commitment!.id)?.state).toBe("open");
    await expect(tool(settlement, "flow.post", { text: "还有一项待验，等你安排。" })).rejects.toThrow(/先 thread.inspect/);
    await endTurn("dbg");
    const retry = await memberTurn("dbg");
    expect(runtime.sessions.get(retry.sessionId)!.runs.at(-1)?.requestId).toMatch(/:recover$/);
    await endTurn("dbg");
    expect(runtime.sessions.get(retry.sessionId)!.runs.filter(run => run.requestId?.endsWith(":recover"))).toHaveLength(1);
    const fallback = (await posted()).find((event) => event.payload.messageId.startsWith("m_settlement_"));
    expect(fallback?.payload.text).toContain("待验");
    expect(fallback?.payload.text).not.toContain("修复已完成");
    expect(fallback?.payload.evidence).toEqual([resultRef]);
    expect(await repo.read<FlowThreadResult>(CH, resultKey(threadId, runId))).toMatchObject({
      outcome: "partial",
    });
  });

  it.each([true, false])("consolidates two execution results into one chat update (model posts: %s)", async (modelPosts) => {
    const first = await post("看一下登录页");
    await o.applier.apply(decision({ messageIds: [first], action: "answer", agentId: "rev" }));
    await settle();
    const firstTurn = await memberTurn("rev");
    const login = await tool(firstTurn, "thread.start", { title: "登录页", brief: "检查登录页" });
    await tool(firstTurn, "flow.post", {
      text: "我先看登录页。", replyTo: [first], commit: { text: "检查登录表单", threadIds: [login.threadId] },
    });
    await endTurn("rev");

    const second = await post("也看一下设置页");
    await o.applier.apply(decision({ messageIds: [second], action: "answer", agentId: "rev" }));
    await settle();
    const secondTurn = await memberTurn("rev");
    const settings = await tool(secondTurn, "thread.start", { title: "设置页", brief: "检查设置页" });
    await tool(secondTurn, "flow.post", { text: "设置页也一起看。", replyTo: [second] });

    const loginRun = await executorDelivers(login.threadId as string, { outcome: "done", conclusion: "登录表单可以正常提交。" }, TRANSCRIPT, false);
    await executorDelivers(settings.threadId as string, { outcome: "need_input", conclusion: "设置页已检查。", questions: ["提醒功能是否默认开启？"] }, TRANSCRIPT, false);
    await endTurn("rev");
    const reportTurn = await memberTurn("rev");
    const input = runtime.sessions.get(reportTurn.sessionId)!.runs.at(-1)!.message;
    expect(input).toContain("把本轮多个事项结果合成一条");
    expect(input).toContain("登录表单可以正常提交");
    expect(input).toContain("提醒功能是否默认开启");

    const detail = { title: "收尾报告", body: "登录表单正常提交。设置项仍待确认。" };
    if (modelPosts) {
      const loginCommitment = (await o.members!.board(CH, "rev")).commitments.find((item) => item.text === "检查登录表单")!;
      await expect(tool(reportTurn, "flow.post", {
        text: "全部已完成。", completed: true, evidence: [{ threadId: login.threadId, runId: loginRun, kind: "result" }],
      })).rejects.toMatchObject({ code: "REFERENCE" });
      await tool(reportTurn, "flow.post", {
        text: "登录页检查已完成，表单能正常提交。设置页的提醒功能需要默认开启吗？",
        threadId: login.threadId,
        detail,
        commit: { done: loginCommitment.id },
      });
      expect((await o.members!.boards.get(CH, "rev")).commitments.find((item) => item.id === loginCommitment.id)?.state).toBe("done");
      await tool(reportTurn, "flow.post", { text: "这是重复汇报。" });
    }
    await endTurn("rev");
    const reports = (await posted()).filter((event) => event.payload.messageId.startsWith("m_settlement_"));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.payload.text).toMatch(/登录.*设置.*默认开启/);
    expect(reports[0]?.payload.detail).toEqual(modelPosts ? detail : undefined);
    expect(reports[0]?.payload.evidence).toEqual(expect.arrayContaining([
      { threadId: login.threadId, runId: loginRun, kind: "result" },
    ]));
    expect(reports[0]?.payload.text).not.toContain(TRANSCRIPT);
    expect(await repo.read<FlowThreadResult>(CH, resultKey(login.threadId as string, loginRun))).toMatchObject({ runId: loginRun });
  });

  it("projects a failed execution as failed even after the executor reported done", async () => {
    const messageId = await post("检查登录页");
    await o.applier.apply(decision({ messageIds: [messageId], action: "answer", agentId: "rev" }));
    await settle();
    const owner = await memberTurn("rev");
    const { threadId: id } = await tool(owner, "thread.start", { title: "检查登录", brief: "检查登录表单" });
    const threadId = id as string;
    await tool(owner, "flow.post", { text: "开始检查。", replyTo: [messageId] });
    await endTurn("rev");
    const sessionId = await threadSession(threadId);
    for (let retry = 0; retry < 2; retry += 1) {
      runtime.finish(sessionId, "failed");
      await settle();
    }
    const runId = runtime.sessions.get(sessionId)!.runs.at(-1)!.runId;
    await expect(seedResult(threadId, { outcome: "done", conclusion: "检查已完成。" })).resolves.toMatchObject({ outcome: "done" });
    runtime.finish(sessionId, "failed");
    await settle();
    const settled = await memberTurn("rev");
    await expect(tool(settled, "flow.post", { text: "检查已完成。" })).rejects.toMatchObject({ code: "REFERENCE" });
    expect(await repo.read<FlowThreadResult>(CH, resultKey(threadId, runId))).toMatchObject({ outcome: "failed" });
    const facts = { threadId, attempted: "已重新运行两次", blocker: "执行进程均在启动后失败" };
    const report = { text: "执行进程重试后仍然失败，页面待验。", recoveryBlockers: [facts] };
    await expect(tool(settled, "flow.post", report)).rejects.toThrow(/thread.inspect/);
    await tool(settled, "thread.inspect", { threadId });
    await tool(settled, "flow.post", report);
    await endTurn("rev");
    expect(runtime.sessions.get(settled.sessionId)!.runs.some(run => run.requestId?.endsWith(":recover"))).toBe(false);
    expect((await posted()).find((event) => event.payload.messageId.startsWith("m_settlement_"))?.payload.text).toBe(report.text);
  });

  it("posts a receipt only when the run produced no answer", async () => {
    const m1 = await post("帮我看下这个报错");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const { sessionId } = await memberTurn("dbg");
    runtime.finish(sessionId, "completed", "");
    await settle();
    const receipt = (await posted()).find((e) => e.actor.kind === "system" && e.payload.replyTo?.includes(m1));
    expect(receipt?.payload.text).toBe("阿澈 收到，稍后回复。");
  });

  it("keeps internal retries silent and sends one truthful reply after they are exhausted", async () => {
    const id = await post("查一下进度", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [id], action: "reply", agentId: "dbg", replyKind: "status_digest" }));
    await settle();
    const { sessionId } = await memberTurn("dbg");
    const replies = async () => (await posted()).filter(e => e.actor.kind === "system" && e.payload.replyTo?.includes(id));
    for (let attempt = 0; attempt < FLOW_MEMBER_RUN_RETRIES; attempt++) {
      expect(await replies()).toHaveLength(0);
      runtime.finish(sessionId, "failed", "internal error: READ_ONLY_SESSION");
      await settle();
    }
    expect((await replies()).map(e => e.payload.text)).toEqual(["阿澈 这次没能取得结果。"]);
  });

  it("gives members every work tool, keeps each side's flow tools apart, and runs the HTTP entry by marker (§18.1 3)", async () => {
    const memberSession = { sessionMetadata: { flow: { role: "member", channelId: CH } } } as never;
    
    const executorSession = { sessionMetadata: { flow: { role: "executor", channelId: CH, readonly: true } } } as never;
    const plain = { sessionMetadata: null } as never;
    const coordinator = { sessionMetadata: { flow: { role: "member", coordinatesExecution: true } } } as never;
    for (const id of ["webSearch", "browser.navigate", "browser.snapshot", "browser.close"])
      expect(flowRoleMount(coordinator, id), id).toBeUndefined();
    expect(flowRoleMount(coordinator, "bash")).toBeUndefined();
    expect(flowRoleMount(memberSession, "flow.post")).toBe(true);
    expect(flowRoleMount(memberSession, "thread.start")).toBe(true);
    for (const toolId of ["file.write", "bash", "run", "webSearch", "subagent.run"])
      expect(flowRoleMount(memberSession, toolId), toolId).toBeUndefined();
    expect(flowRoleMount(memberSession, "flow.result")).toBeUndefined();
    expect(flowRoleMount(memberSession, "human.ask")).toBeUndefined();
    expect(flowRoleMount(memberSession, "closeout.report")).toBeUndefined();
    expect(flowRoleMount(executorSession, "closeout.report")).toBeUndefined();
    expect(flowRoleMount(plain, "closeout.report")).toBeUndefined();
    
    expect([...flowResidentToolIds(memberSession, ["flow.post", "thread.start", "peer.ask", "flow.result", "agent.discover"])])
      .toEqual(["flow.post", "thread.start", "peer.ask"]);
    expect(flowResidentToolIds(plain, ["flow.post"]).size).toBe(0);
    expect(flowRoleMount(executorSession, "flow.post")).toBe(false);
    expect(flowRoleMount(executorSession, "peer.ask")).toBe(false);
    expect(flowRoleMount(executorSession, "flow.result")).toBeUndefined();
    expect(flowRoleMount(executorSession, "file.write")).toBeUndefined();
    expect(flowRoleMount(executorSession, "bash")).toBeUndefined();
    
    const narrowed = { sessionMetadata: { flow: { role: "member", channelId: CH, hiddenTools: ["browser.", "webSearch", "flow.post"] } } } as never;
    expect(flowRoleMount(narrowed, "browser.click")).toBeUndefined();
    expect(flowRoleMount(narrowed, "webSearch")).toBeUndefined();
    expect(flowRoleMount(narrowed, "web.fetch")).toBeUndefined();
    expect(flowRoleMount(narrowed, "flow.post")).toBe(true);
    expect(flowRoleMount(executorSession, "human.ask")).toBeUndefined();
    expect(flowRoleMount(plain, "flow.post")).toBe(false);
    expect(flowRoleMount(plain, "file.write")).toBeUndefined();

    
    const m1 = await post("修一下");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const t = await tool(await memberTurn("dbg"), "thread.start", { title: "修", brief: "修一下" });
    const exec = await threadSession(t.threadId as string);
    await expect(tool({ sessionId: exec, runId: "x" }, "flow.post", { text: "hi" })).rejects.toThrow(/只有成员会话/);
  });

  it("bounds a member turn only when its session declared limits (§18.1 4)", () => {
    const session = { id: "s", activeRunId: "r", sessionMetadata: { flow: { role: "member", turn: { maxSteps: 3, readCalls: 2 } } } } as never;
    const open = { id: "s", activeRunId: "r", sessionMetadata: { flow: { role: "member" } } } as never;
    const now = new Date().toISOString();
    setFlowTurnToolCallReader(() => Array.from({ length: 20 }, (_, i) => ({ toolId: i % 2 ? "bash" : "file.write", startedAt: now })));
    try {
      expect(flowMemberTurnError(session, "file.read")).toMatch(/本轮该收尾/);
      expect(flowMemberTurnError(session, "flow.post")).toBeNull();
      expect(flowMemberTurnError(session, "peer.ask")).toBeNull();
      expect(flowMemberTurnError(open, "bash")).toBeNull();
    } finally {
      setFlowTurnToolCallReader(() => []);
    }
  });

  it("routes by capability without the domain vocabulary (§18.1 8)", () => {
    const ctx = {
      channelId: CH, channelKind: "container" as const, members, threads: [], candidateRoles: [],
      memberCapabilities: new Map([
        ["dbg", { roleName: "排障", summary: "", capabilities: [{ id: "diagnose", description: "" }] }],
        ["ver", { roleName: "验证", summary: "", capabilities: [{ id: "verify", description: "" }] }],
        ["rev", { roleName: "统筹", summary: "", capabilities: [{ id: "dispatch", description: "" }] }],
      ]),
    };
    
    expect(pickOwnerByCapability(ctx, 0)?.agentId).toBe("rev");
  });

  it("asks a colleague by capability, wakes the asker with the reply, and times out to a timer (§18.1 9, 10)", async () => {
    const m1 = await post("这个改动验证过吗");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const a = await memberTurn("dbg");
    const t = await tool(a, "thread.start", { title: "改动", brief: "改一下" });
    const asked = await tool(a, "peer.ask", { to: { capability: "verify" }, question: "这个事项能帮忙验证吗？", threadId: t.threadId });
    expect(asked.to).toBe("ver");
    await tool(a, "flow.post", { text: "我问一下老砚。", replyTo: [m1] });
    await endTurn("dbg");

    
    const b = await memberTurn("ver");
    const bTurn = runtime.sessions.get(b.sessionId)!.runs.at(-1)!.message ?? "";
    expect(bTurn).toContain("这个事项能帮忙验证吗");
    expect(bTurn).toContain("相关事项的结构化状态");
    expect(ngramContainment(bTurn, TRANSCRIPT)).toBeLessThan(0.3);
    await tool(b, "peer.reply", { correlationId: asked.correlationId, text: "可以，等结果出来我跑一遍。", outcome: "answered" });
    await endTurn("ver");

    const peers = (await posted()).filter((e) => e.payload.peer);
    expect(peers.map((e) => e.payload.peer!.kind)).toEqual(["request", "reply"]);
    const aDirect = await memberDirectId("dbg");
    expect(aDirect).toBeTruthy();
    const aInbox = await o.members!.inbox.get(aDirect!, "dbg");
    expect(aInbox.entries.some((e) => e.kind === "peer_reply")).toBe(true);

    
    const c = await post("再问一个");
    await o.applier.apply(decision({ messageIds: [c], action: "answer", agentId: "dbg" }));
    await settle();
    const again = await memberTurn("dbg");
    const late = await tool(again, "peer.ask", { to: { agentId: "rev" }, question: "有空看看吗？", deadlineSec: 30 });
    await tool(again, "flow.post", { text: "好", replyTo: [c] });
    await endTurn("dbg");
    await o.members!.peer.expire(CH, Date.now() + 60_000);
    const dbgDirect = await memberDirectId("dbg");
    expect(dbgDirect).toBeTruthy();
    const timers = (await o.members!.inbox.get(dbgDirect!, "dbg")).entries.filter((e) => e.kind === "timer");
    expect(timers.some((e) => e.correlationId === late.correlationId)).toBe(true);
  });

  it("lets a member peek a colleague's threads through the tool path without waking, writing or spending budget", async () => {
    const m1 = await post("看一下");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const a = await memberTurn("dbg");
    const t = await tool(a, "thread.start", { title: "改动", brief: "改一下登录" });
    await tool(a, "peer.ask", { to: { agentId: "ver" }, question: "帮忙看下？", threadId: t.threadId });
    await tool(a, "flow.post", { text: "我问一下老砚。", replyTo: [m1] });
    await endTurn("dbg");
    const b = await memberTurn("ver");

    const peek = vi.spyOn(o.members!.peer, "peek");
    const append = vi.spyOn(ledger, "append");
    const enqueue = vi.spyOn(o.members!.inbox, "enqueue");
    const eventsBefore = (await events()).length;
    const inboxBefore = JSON.stringify(await o.members!.inbox.get(CH, "dbg"));

    const out = await tool(b, "peer.peek", { to: { agentId: "dbg" } }) as unknown as Extract<FlowPeerPeekResult, { ok: true }>;

    expect(peek).toHaveBeenCalledTimes(1);
    expect(peek).toHaveBeenCalledWith(expect.objectContaining({ from: "ver", role: "member", to: { agentId: "dbg" } }));
    expect(out.ok).toBe(true);
    expect(out.agentId).toBe("dbg");
    expect(out.open.map((x) => x.threadId)).toEqual([t.threadId]);
    expect(out.open[0]).toMatchObject({ title: "改动", brief: "改一下登录" });
    expect(out.recentClosed).toEqual([]);
    expect(out.updatedAt).toBeTruthy();
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(2400);
    expect(JSON.stringify(out)).not.toContain(TRANSCRIPT);

    expect(append).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect((await events()).length).toBe(eventsBefore);
    expect(JSON.stringify(await o.members!.inbox.get(CH, "dbg"))).toBe(inboxBefore);

    const empty = await tool(b, "peer.peek", { to: { agentId: "rev" } }) as unknown as Extract<FlowPeerPeekResult, { ok: true }>;
    expect(empty).toMatchObject({ ok: true, open: [], recentClosed: [], empty: expect.stringContaining("柚子") });
    const refused = await tool(b, "peer.peek", { to: { capability: "verify" } });
    expect(refused).toMatchObject({ ok: false, reason: expect.stringContaining("capability") });
    expect(await tool(b, "peer.peek", { to: { agentId: "nobody" } })).toMatchObject({ ok: false, reason: expect.stringContaining("nobody") });
  });

  it("does not let an executor or a non-Flow session reach peer.peek", async () => {
    const m1 = await post("看一下");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const a = await memberTurn("dbg");
    const t = await tool(a, "thread.start", { title: "改动", brief: "改一下" });
    const sessionId = await threadSession(t.threadId as string);
    const runId = runtime.sessions.get(sessionId)!.runs.at(-1)!.runId;
    const peek = vi.spyOn(o.members!.peer, "peek");

    await expect(tool({ sessionId, runId }, "peer.peek", { to: { agentId: "ver" } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(tool({ sessionId: "s_not_flow", runId: null }, "peer.peek", { to: { agentId: "ver" } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(peek).not.toHaveBeenCalled();

    const executorMount = { id: "x", parentSessionId: null, profileId: "synax", sessionMetadata: { flow: { channelId: CH, role: "executor" } } } as never;
    expect(flowRoleMount(executorMount, "peer.peek")).toBe(false);
    expect(flowRoleMount({ id: "plain", parentSessionId: null, profileId: "synax", sessionMetadata: {} } as never, "peer.peek")).toBe(false);
    const registered = flowAgentTools.find((tool) => tool.id === "peer.peek")!;
    expect(registered.inputSchema!.safeParse({ to: { agentId: "ver" }, threadId: "t1" }).success).toBe(true);
    expect(registered.inputSchema!.safeParse({ to: { capability: "verify" } }).success).toBe(false);
    expect(registered.inputSchema!.safeParse({ to: { agentId: "ver" }, capability: "x" }).success).toBe(false);
  });

  it("turns an over-limit exchange into a question for the user (§18.1 11)", async () => {
    await ledger.patchChannel(CH, { settings: { hop: 1 } });
    const m1 = await post("问问同事");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const a = await memberTurn("dbg");
    const first = await tool(a, "peer.ask", { to: { agentId: "rev" }, question: "Q1" });
    for (let i = 0; i < 3; i += 1) await tool(a, "peer.ask", { to: { agentId: "rev" }, question: `Q${i + 2}`, correlationId: first.correlationId });
    const asks = (await posted()).filter((e) => e.actor.kind === "system" && e.payload.ask?.length);
    expect(asks.length).toBeGreaterThan(0);
    expect(asks[0]!.payload.fromAgentId).toBe("dbg");
    expect((await posted()).filter((e) => e.payload.peer).every((e) => e.actor.kind === "agent")).toBe(true);
    const { directId, summaries, snap } = await projectFor("dbg");
    expect(directId).toBeTruthy();
    expect(summaries.find((item) => item.channelId === directId)?.waitingThreads).toBeGreaterThan(0);
    const originals = ["Q1", "Q2", "Q3", "Q4"];
    const surface = userFacingEscalateCopy(snap);
    expect(surface.texts.some((text) => text === "同一个问题已经来回 3 次，需要你决定")).toBe(true);
    expect(surface.all.every((text) => originals.every((original) => !text.includes(original)))).toBe(true);
    expect((snap?.projectedEvents ?? []).some((event) => event.type === "message.posted" && event.payload.peer)).toBe(false);
    expect((await posted()).some((event) => event.payload.peer && originals.includes(event.payload.text))).toBe(true);
  });

  it("escalates a peer.ask hop cap without putting the peer question on the user surface", async () => {
    await ledger.patchChannel(CH, { settings: { hop: 1 } });
    const original = "按钮对齐了吗";
    await o.members!.peer.ask({ channelId: CH, from: "dbg", to: { agentId: "rev" }, question: original, hop: 1 });
    const { directId, summaries, snap } = await projectFor("dbg");
    expect(directId).toBeTruthy();
    expect(summaries.find((item) => item.channelId === directId)?.waitingThreads).toBeGreaterThan(0);
    const surface = userFacingEscalateCopy(snap);
    expect(surface.texts).toContain("成员之间已经转了 1 跳，需要你决定");
    expect(surface.all.every((text) => !text.includes(original))).toBe(true);
    expect((snap?.projectedEvents ?? []).some((event) => event.type === "message.posted" && event.payload.peer)).toBe(false);
  });

  it("escalates a peer.tell hop cap without putting the notice text on the user surface", async () => {
    await ledger.patchChannel(CH, { settings: { hop: 1 } });
    const original = "稿已经对齐，你先看日历";
    await o.members!.peer.tell({ channelId: CH, from: "dbg", to: { agentId: "rev" }, text: original, hop: 1 });
    const { directId, summaries, snap } = await projectFor("dbg");
    expect(directId).toBeTruthy();
    expect(summaries.find((item) => item.channelId === directId)?.waitingThreads).toBeGreaterThan(0);
    const surface = userFacingEscalateCopy(snap);
    expect(surface.texts).toContain("成员之间已经转了 1 跳，需要你决定");
    expect(surface.all.every((text) => !text.includes(original))).toBe(true);
    expect((snap?.projectedEvents ?? []).some((event) => event.type === "message.posted" && event.payload.peer)).toBe(false);
  });

  it("plays a ten-round relay among three members without the user, then stops on its own", async () => {
    const m1 = await post("你们三个玩成语接龙，连续 10 轮");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const order = ["dbg", "ver", "rev"];
    const first = await memberTurn("dbg");
    const started = await tool(first, "flow.post", { text: "一鸣惊人", replyTo: [m1], relay: { to: { agentId: "ver" }, rounds: 10 } });
    expect(started.relay).toEqual({ round: 1, rounds: 10, next: "ver" });
    
    await expect(tool(first, "flow.post", { text: "再起一条", relay: { to: { agentId: "rev" }, rounds: 3 } })).rejects.toThrow(/已有接力/);
    await endTurn("dbg");

    for (let round = 2; round <= 10; round += 1) {
      const holder = order[(round - 1) % 3]!;
      const turn = await memberTurn(holder);
      const input = runtime.sessions.get(turn.sessionId)!.runs.at(-1)!.message ?? "";
      expect(input).toContain(`接力 ${round}/10`);
      const next = order[round % 3]!;
      
      const result = await tool(turn, "flow.post", { text: `第${round}棒`, ...(round < 10 ? { relay: { to: { agentId: next } } } : {}) });
      expect(result.relay).toEqual(round < 10 ? { round, rounds: 10, next } : { round: 10, rounds: 10, ended: true });
      await endTurn(holder);
    }

    const relayPosts = (await posted()).filter((e) => e.payload.relay);
    expect(relayPosts.map((e) => e.payload.relay!.round).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(relayPosts.every((e) => e.payload.correlationId === relayPosts[0]!.payload.relay!.chainId)).toBe(true);
    
    const chains = await o.members!.relay.chains(CH);
    expect(chains.at(-1)).toMatchObject({ state: "done", round: 10 });
    for (const agentId of order) {
      const box = await o.members!.inbox.get(CH, agentId);
      expect(box.entries.filter((e) => e.index > box.deliveredThrough)).toEqual([]);
    }
    expect((await posted()).filter((e) => e.actor.kind === "system" && e.payload.ask?.length)).toEqual([]);
  });

  it("@ hands the message to the member instead of opening a session; a member's @ wakes a colleague only for the user's request", async () => {
    const m1 = await post("@阿澈 你和老砚对一下登录白屏的复现步骤");
    
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread", agentId: "dbg", source: "fast" }));
    await settle();
    expect(await repo.listThreads(CH)).toEqual([]);
    const name = (id: string) => members.find((m) => m.agentId === id)!.name;
    
    const first = await tool(await memberTurn("dbg"), "flow.post", { text: `@${name("ver")} 复现步骤你补一下`, replyTo: [m1] });
    expect(first.woke).toEqual([name("ver")]);
    await endTurn("dbg");
    const ver = await memberTurn("ver");
    expect(runtime.sessions.get(ver.sessionId)!.runs.at(-1)!.message).toContain(`${name("dbg")} 在群里 @ 了你`);
    
    const back = await tool(ver, "flow.post", { text: `@${name("dbg")} 收到，按你说的走` });
    expect(back.woke).toBeUndefined();
    expect(back.notWoken).toEqual([{ name: name("dbg"), reason: expect.stringContaining("没有驱动事项") }]);
    const aside = await tool(ver, "flow.post", { text: `@${name("rev")} 你也看看` });
    expect(aside.notWoken).toEqual([{ name: name("rev"), reason: expect.stringContaining("没有驱动事项") }]);
    await endTurn("ver");
    for (const agentId of ["dbg", "rev"]) {
      const box = await o.members!.inbox.get(CH, agentId);
      expect(box.entries.filter((e) => e.index > box.deliveredThrough)).toEqual([]);
    }
    expect((await posted()).filter((e) => e.actor.kind === "system" && e.payload.ask?.length)).toEqual([]);
  });

  it("lets an open 事项 drive a chain, still bounded by the 互聊跳数 budget", async () => {
    const m1 = await post("登录后偶发白屏");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const name = (id: string) => members.find((m) => m.agentId === id)!.name;
    const dbg = await memberTurn("dbg");
    const thread = await tool(dbg, "thread.start", { title: "登录后白屏", brief: "复现并修复登录后白屏。" });
    const threadId = thread.threadId as string;
    await tool(dbg, "flow.post", { text: `开了事项。@${name("ver")} 帮看复现`, replyTo: [m1], threadId });
    await endTurn("dbg");
    
    const back = await tool(await memberTurn("ver"), "flow.post", { text: `@${name("dbg")} 按 (a) 走`, threadId });
    expect(back.notWoken).toEqual([{ name: name("dbg"), reason: expect.stringContaining("没有新证据") }]);
    
    const order = ["dbg", "ver", "rev"];
    for (let step = 1; step <= 4; step += 1) {
      const holder = order[step % 3]!;
      const next = order[(step + 1) % 3]!;
      await tool(await memberTurn(holder), "flow.post", { text: `第${step}步。@${name(next)} 你接着看`, threadId });
      await endTurn(holder);
    }
    const asks = (await posted()).filter((e) => e.actor.kind === "system" && e.payload.ask?.length);
    expect(asks).toHaveLength(1);
    expect(asks[0]!.payload.text).toContain("成员之间已经转了 4 跳");
    expect(asks[0]!.payload.threadId).toBe(threadId);
    expect(asks[0]!.payload.fromAgentId).toBeTruthy();
    const { directId, summaries, snap } = await projectFor("dbg");
    expect(directId).toBeTruthy();
    expect(summaries.find((item) => item.channelId === directId)?.waitingThreads).toBeGreaterThan(0);
    expect(projectedTexts(snap).some((text) => text.includes("成员之间已经转了 4 跳"))).toBe(true);
    
    await repo.updateThread(CH, threadId, (r) => ({ ...r, view: { ...r.view, closedAt: "2026-11-16T00:00:00.000Z" } }));
    const m2 = await post("再看一眼");
    await o.applier.apply(decision({ messageIds: [m2], action: "answer", agentId: "rev" }));
    await settle();
    const done = await tool(await memberTurn("rev"), "flow.post", { text: `@${name("dbg")} 再看下`, replyTo: [m2], threadId });
    expect(done.notWoken).toEqual([{ name: name("dbg"), reason: "事项已结束" }]);
  });

  it("projects a continuation-cap handoff escalate onto the item and bumps 需要你", async () => {
    const m1 = await post("登录后偶发白屏");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const started = await tool(await memberTurn("dbg"), "thread.start", { title: "登录后白屏", brief: "复现并修复登录后白屏。" });
    const threadId = started.threadId as string;
    await repo.updateThread(CH, threadId, (record) => {
      if (!record.memberAgent) throw new Error("expected memberAgent after thread.start");
      return { ...record, memberAgent: { ...record.memberAgent, continuations: 5 } };
    });
    const continued = await o.members!.handoff.continueSession(CH, threadId, "stuck");
    expect(continued).toBe(false);
    const asks = (await posted()).filter((e) => e.actor.kind === "system" && e.payload.ask?.length);
    expect(asks.some((event) => event.payload.threadId === threadId && event.payload.text.includes("已经换了"))).toBe(true);
    const { directId, summaries, snap } = await projectFor("dbg");
    expect(directId).toBeTruthy();
    expect(summaries.find((item) => item.channelId === directId)?.waitingThreads).toBeGreaterThan(0);
    expect(projectedTexts(snap).some((text) => text.includes("已经换了") && text.includes("登录后白屏"))).toBe(true);
    expect((snap?.projectedEvents ?? []).some((event) => event.type === "message.posted" && event.payload.peer)).toBe(false);
  });

  it("stores the complete Markdown body and keeps authored detail separate in the event", async () => {
    const m1 = await post("交接时要带什么");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    const long = "长".repeat(201);
    const folded = await tool(turn, "flow.post", { text: long, replyTo: [m1] });
    const foldedEvent = (await posted()).find((e) => e.payload.messageId === folded.messageId)!;
    expect(foldedEvent.payload.text).toBe(long);
    expect(foldedEvent.payload.detail).toBeUndefined();
    const markdown = "交接清单：\n\n1. 修前基线\n2. 语言口径";
    const list = await tool(turn, "flow.post", { text: markdown, replyTo: [m1] });
    expect((await posted()).find((e) => e.payload.messageId === list.messageId)?.payload.text).toBe(markdown);
    await expect(tool(turn, "flow.post", { text: "按 (a) 走", replyTo: [m1], detail: { title: "交接清单" } })).rejects.toThrow(/title 和 body/);
    const body = "1. 修前基线：1280 / 1440 / 1920 × 抽屉开/关\n2. 语言口径：locale=en 下的文案 key\n3. 改动文件清单";
    const ok = await tool(turn, "flow.post", { text: "按 (a) 走，交接清单见卡片。耗时约 3.5 小时。", replyTo: [m1], detail: { title: "交接清单", body } });
    const event = (await posted()).find((e) => e.payload.messageId === ok.messageId)!;
    expect(event.payload.detail).toEqual({ title: "交接清单", body });
    expect(event.payload.text).toBe("按 (a) 走，交接清单见卡片。耗时约 3.5 小时。");
  });

  it("keeps a long report in the message body past the detail size limit", async () => {
    const m1 = await post("把完整报告发出来");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    const huge = "报".repeat(7000);
    const ok = await tool(turn, "flow.post", { text: huge, replyTo: [m1] });
    const event = (await posted()).find((e) => e.payload.messageId === ok.messageId)!;
    expect(event.payload.text).toBe(huge);
    expect(event.payload.detail).toBeUndefined();
    expect(event.payload.attachments).toBeUndefined();
    await expect(tool(turn, "flow.post", { text: "字".repeat(100_001) })).rejects.toThrow(/100000/);
  });

  it("publishes a validated HTML snapshot with the member reply", async () => {
    const messageId = await post("把统计表直接显示在对话里");
    await o.applier.apply(decision({ messageIds: [messageId], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    const args = { text: "这里是统计表。", replyTo: [messageId] };
    const title = "分类统计";

    for (const html of ["<iframe></iframe>", "<html><body>统计</body></html>", `<p>${"表".repeat(11_000)}</p>`]) {
      await expect(tool(turn, "flow.post", { ...args, visualization: { title, html } })).rejects.toMatchObject({ code: "VALIDATION" });
    }
    expect((await posted()).some((event) => event.actor.kind === "agent")).toBe(false);

    const html = "<table><thead><tr><th>类别</th><th>数量</th></tr></thead><tbody><tr><td>步骤</td><td>16</td></tr></tbody></table>";
    const visualization = { title, html, mode: "wide" };
    const result = await tool(turn, "flow.post", { ...args, visualization });
    expect(result).toMatchObject({ posted: true, visualizationPosted: true });
    expect((await posted()).find((event) => event.payload.messageId === result.messageId)?.payload).toMatchObject({ ...args, visualization });
  });

  it("refuses a relay turn that names no next member, and lets the holder stop it", async () => {
    const m1 = await post("接龙 5 轮");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    await tool(await memberTurn("dbg"), "flow.post", { text: "一马当先", replyTo: [m1], relay: { to: { agentId: "ver" }, rounds: 5 } });
    await endTurn("dbg");
    const b = await memberTurn("ver");
    await expect(tool(b, "flow.post", { text: "先到为止" })).rejects.toThrow(/relay\.to/);
    const stopped = await tool(b, "flow.post", { text: "不玩了", relay: { stop: true } });
    expect(stopped.relay).toEqual({ round: 2, rounds: 5, ended: true });
    expect((await o.members!.relay.chains(CH)).at(-1)!.state).toBe("stopped");
  });

  it("sends a failed verification back, and turns the third bounce into a question (§18.1 13, §10.5)", () => {
    const back = (from: string, to: string) => ({ id: `${from}${to}`, threadId: "t", from, to, reason: "【退回】x", note: "", auto: true, state: "accepted" as const, continueSession: true, at: "" });
    const fwd = (from: string, to: string) => ({ ...back(from, to), reason: "交给验证" });
    
    expect(checkHandoff({ firstOwner: "dbg", currentOwner: "dbg", handoffs: [fwd("dbg", "ver"), back("ver", "dbg")], to: "ver", backTo: false }).ok).toBe(true);
    
    const handoffs = [fwd("dbg", "ver"), back("ver", "dbg"), fwd("dbg", "ver"), back("ver", "dbg"), fwd("dbg", "ver")];
    expect(checkHandoff({ firstOwner: "dbg", currentOwner: "ver", handoffs, to: "dbg", backTo: true })).toMatchObject({ ok: false, reason: "back_limit" });
  });

  it("continues a full execution session in the same work directory with a transcript-free packet (§18.1 14)", async () => {
    const m1 = await post("做个大改");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "rev" }));
    await settle();
    const t = await tool(await memberTurn("rev"), "thread.start", { title: "大改", brief: "评审一下大改" });
    const threadId = t.threadId as string;
    const oldSession = await threadSession(threadId);
    runtime.contextRatios.set(oldSession, 0.8);
    await executorDelivers(threadId, { outcome: "partial", conclusion: "看了一半，上下文快满了。" }, TRANSCRIPT, false);

    const record = (await repo.getThread(CH, threadId))!;
    expect(record.view.rootSessionId).not.toBe(oldSession);
    expect(record.view.sessionChain?.map((l) => l.state)).toEqual(["superseded", "active"]);
    const fresh = runtime.sessions.get(record.view.rootSessionId)!;
    expect(fresh.input.workDir).toBe(`/work/p1`);
    const firstTurn = fresh.runs[0]?.message ?? "";
    expect(firstTurn).toContain("状态包");
    expect(ngramContainment(firstTurn, TRANSCRIPT)).toBeLessThan(0.3);
    const before = runtime.sessions.size;
    runtime.emit(oldSession);
    await o.reconcileNow();
    await settle();
    expect(runtime.sessions.size).toBe(before);
  });

  it("rotates a member session past 128K tokens and leaves a handover note (§6.2)", async () => {
    const m1 = await post("看下登录页");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    await tool(await memberTurn("dbg"), "flow.post", { text: "登录页我在看，先查鉴权。", replyTo: [m1] });
    await endTurn("dbg");
    const first = (await o.members!.sessions.get(CH, "dbg"))!;
    expect(first.epoch).toBe(1);
    
    runtime.contextUsages.set(first.sessionId, { total: 150_000, limit: 1_000_000 });

    const m2 = await post("进展如何");
    await o.applier.apply(decision({ messageIds: [m2], action: "answer", agentId: "dbg" }));
    await settle();
    const next = (await o.members!.sessions.get(CH, "dbg"))!;
    expect(next.epoch).toBe(2);
    expect(next.retired).toEqual([first.sessionId]);
    expect(next.handover).toMatchObject({ epoch: 2, reason: "context", previousSessionId: first.sessionId });
    expect(next.handover!.text).toContain("登录页我在看，先查鉴权。");
    expect(next.handover!.text).toContain("看下登录页");
    
    expect((await memberTurn("dbg")).sessionId).toBe(next.sessionId);
  });

  it("pauses automatic handoff while the user drives the execution session (§18.1 16)", async () => {
    const m1 = await post("修个 bug");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const threadId = (await tool(await memberTurn("dbg"), "thread.start", { title: "bug", brief: "修 bug" })).threadId as string;
    const exec = await threadSession(threadId);
    const s = runtime.sessions.get(exec)!;
    runtime.finish(exec, "completed");
    await settle();
    s.status = "idle";
    runtime.userRun(exec);
    await settle();
    expect((await repo.getThread(CH, threadId))!.view.userIntervened).toBe(true);
    
    await expect(tool(await memberTurn("dbg").catch(() => ({ sessionId: "", runId: "" })), "thread.send", { threadId, text: "停", interrupt: true })).rejects.toThrow();
    await executorDelivers(threadId, { outcome: "done", conclusion: "改好了", checks: [{ id: "regression-test", command: "t", status: "passed" }] });
    expect((await repo.getThread(CH, threadId))!.view.ownerAgentId).toBe("dbg");
  });

  it("keeps member turns out of the thread run gate (§18.1 17)", async () => {
    const m1 = await post("在吗");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const slots = await runtime.listFlowRunSlots();
    expect(slots).toHaveLength(0);
  });

  it("keeps today's flow exactly when the switch is off (§18.1 18)", async () => {
    on = false;
    const m1 = await post("做一个登录页");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread", agentId: "dbg" }));
    await settle();
    expect(await o.members!.sessions.list(CH)).toEqual([]);
    const thread = (await repo.listThreads(CH))[0]!;
    expect(thread.memberAgent).toBeUndefined();
    expect((runtime.sessions.get(thread.view.rootSessionId)!.input.metadata as { flow: { role?: string } }).flow.role).toBeUndefined();
  });

  it("成员在自己会话里干活时，群里看得到工作状态和中间事件", async () => {
    const m1 = await post("把登录页改成深色", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const { sessionId } = await memberTurn("dbg");

    
    runtime.set(sessionId, {
      status: "running",
      toolCalls: [{ id: "call-1", toolId: "bash", category: "shell", status: "running", startedAt: "2026-11-16T09:59:30.000Z", inputSummary: "npx vitest run src/auth" }],
    });
    await settle();

    const work = o.liveValues(CH).filter((event) => event.type === "live.work");
    expect(work).toHaveLength(1);
    expect(work[0]).toMatchObject({ agentId: "dbg", sessionId, status: "working", activity: "npx vitest run src/auth" });

    
    runtime.finish(sessionId, "completed");
    await settle();
    expect(o.liveValues(CH).filter((event) => event.type === "live.work")[0]).toMatchObject({ agentId: "dbg", status: "idle" });
  });

  it("投递被拒绝时换新 request id 重投，成员照常回答而不是永久卡死", async () => {
    const m1 = await post("帮我看下这个报错", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const { sessionId, index } = await holdMemberBatch("dbg", 0);

    o.members!.wake(CH, "dbg");
    await settle();

    const box = await o.members!.inbox.get(CH, "dbg");
    expect(box.blocked).toBeNull();
    expect(box.deliveredThrough).toBe(index);
    
    expect(runtime.submits.at(-1)!.requestId).toBe(`${memberRequestId(sessionId, index, index)}:delivery1`);
    expect((await posted()).filter((e) => e.payload.text.includes("暂时无法接手"))).toHaveLength(0);
  });

  it("投递重试与运行失败重试各用各的编号，同一会话不会撞车", async () => {
    const m1 = await post("帮我看下这个报错", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const { sessionId, index } = await holdMemberBatch("dbg", 0);
    const base = memberRequestId(sessionId, index, index);

    o.members!.wake(CH, "dbg");
    await settle();
    const deliveryRunId = runtime.sessions.get(sessionId)!.runs.at(-1)!.requestId!;
    expect(deliveryRunId).toBe(`${base}:delivery1`);

    
    
    
    runtime.finish(sessionId, "failed", "provider error");
    await settle();
    const resumed = runtime.submits.at(-1)!;
    expect(resumed.requestId.startsWith(`${base}:retry`)).toBe(true);
    expect(resumed.requestId).not.toBe(deliveryRunId);
  });

  it("delivery 重试产生的运行照样结算回自己的批次", async () => {
    const m1 = await post("帮我看下这个报错", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const { sessionId, index } = await holdMemberBatch("dbg", 0);

    o.members!.wake(CH, "dbg");
    await settle();
    expect(runtime.sessions.get(sessionId)!.runs.at(-1)!.requestId).toBe(`${memberRequestId(sessionId, index, index)}:delivery1`);

    
    
    runtime.finish(sessionId, "completed");
    await settle();

    const answer = (await posted()).find((e) => e.actor.kind === "agent" && e.payload.replyTo?.includes(m1));
    expect(answer?.payload.text).toBe("done");
  });

  it("投递重试的 run 也能读回自己的批次（互聊跳数从批次续上）", async () => {
    const m1 = await post("帮我看下这个报错", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    
    await repo.mutate<FlowMemberInbox>(CH, memberInboxKey("dbg"), (current) => ({
      ...current!,
      entries: current!.entries.map((entry) => (entry.index === 1 ? { ...entry, hop: 2 } : entry)),
    }));
    const { sessionId, index } = await holdMemberBatch("dbg", 0);

    o.members!.wake(CH, "dbg");
    await settle();
    const run = runtime.sessions.get(sessionId)!.runs.at(-1)!;
    expect(run.requestId).toBe(`${memberRequestId(sessionId, index, index)}:delivery1`);

    
    
    await tool({ sessionId, runId: run.runId }, "peer.ask", { to: { agentId: "ver" }, question: "设置页的提醒默认开吗？" });
    const asked = (await o.members!.inbox.get(CH, "ver")).entries.filter((entry) => entry.kind === "peer_request");
    expect(asked.at(-1)?.hop).toBe(3);
  });

  it("连续投递失败保留诊断，群里只通知一次消息状态", async () => {
    const m1 = await post("帮我看下这个报错", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    
    
    await holdMemberBatch("dbg", FLOW_UNKNOWN_ATTEMPTS);

    o.members!.wake(CH, "dbg");
    await settle();

    const held = (await o.members!.inbox.get(CH, "dbg")).blocked;
    expect(held?.reason).toContain(`已重试 ${FLOW_UNKNOWN_ATTEMPTS} 次`);
    expect(held?.reason).toContain("已失败");
    const notes = (await posted()).filter((e) => e.actor.kind === "system" && e.payload.text.includes("暂时无法接手"));
    expect(notes.map((e) => e.payload.text)).toEqual(["阿澈 暂时无法接手，消息已保留。"]);
    
    const live = o.liveValues(CH).filter((event) => event.type === "live.work" && event.agentId === "dbg");
    expect(live.at(-1)).toMatchObject({ status: "idle" });

    
    o.members!.wake(CH, "dbg");
    await settle();
    expect((await posted()).filter((e) => e.payload.text.includes("暂时无法接手"))).toHaveLength(1);

    
    
    await o.stop();
    await boot();
    expect(o.liveValues(CH).filter((event) => event.type === "live.work")).toEqual([]);

    await o.reconcileNow();

    expect(o.liveValues(CH).filter((event) => event.type === "live.work")).toEqual([
      expect.objectContaining({ agentId: "dbg", status: "idle" }),
    ]);
    
    expect((await posted()).filter((e) => e.payload.text.includes("暂时无法接手"))).toHaveLength(1);
  });

  it("writes the computed stance assembly onto the member session before the turn", async () => {
    const m1 = await post("这几个互不依赖的改动面分头做，跨天盯住整盘", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const { sessionId } = await memberTurn("dbg");
    const marker = await runtime.readMarker(sessionId);
    expect(marker).toMatchObject({ role: "member", assembly: { intent: "multi-unit", stance: "coordinator" } });
  });

  it("opens a unit in goal mode with policy-selected effort, and rejects a cross-family model", async () => {
    await ledger.putMember(CH, { ...members[0]!, model: "anthropic/claude-opus-4", reasoningEffort: "high" });
    const m1 = await post("做到测绿为止，复现消失再收", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    await expect(tool(turn, "thread.start", {
      title: "测绿", brief: "做到测绿为止，复现消失再收", model: "openai/gpt-5",
    })).rejects.toMatchObject({ code: "VALIDATION" });
    const opened = await tool(turn, "thread.start", { title: "测绿", brief: "做到测绿为止，复现消失再收" });
    expect(opened).toMatchObject({ mode: "goal", reasoningEffort: "xhigh", model: "anthropic/claude-opus-4" });
    const record = (await repo.getThread(CH, opened.threadId as string))!;
    expect(record.view.mode).toBe("goal");
    expect(record.sessionConfig).toMatchObject({ mode: "goal", model: "anthropic/claude-opus-4", reasoningEffort: "xhigh" });
    const exec = await runtime.readMarker(record.view.rootSessionId);
    expect(exec).toMatchObject({ role: "executor", assembly: { stance: "owner", goal: "start" } });
  });

  it("keeps a hire-time super pin and reports a completed unit without starting a review", async () => {
    await ledger.putMember(CH, { ...members[0]!, mode: "super", model: "anthropic/claude-opus-4", reasoningEffort: "high" });
    const m1 = await post("做到测绿为止，复现消失再收", ["dbg"]);
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    const opened = await tool(turn, "thread.start", { title: "测绿", brief: "做到测绿为止，复现消失再收", mode: "chat" });
    expect(opened.mode).toBe("super");
    await endTurn("dbg");
    await executorDelivers(opened.threadId as string, {
      outcome: "done",
      conclusion: "已经测绿。",
      checks: [{ id: "regression-test", command: "vitest run", status: "passed" }],
    });
    const { sessionId } = await memberTurn("dbg");
    const marker = await runtime.readMarker(sessionId);
    expect(marker).toMatchObject({ assembly: { stance: "reply", intent: "reply" } });
  });

  it("renders a bounded packet with structured fields only (§10.4)", () => {
    const text = renderHandoffPacket({
      threadId: "t", title: "x", goal: "g", reason: "r", results: [], changes: [{ path: "a", added: 1, deleted: 0 }],
      openQuestions: [], risks: [], commitments: [], workspace: { projectId: "p", workDir: "/w" }, history: [],
    }, 200);
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text).toContain("a +1 -0");
  });

  it("computes a stance from the user message, stores it on both sessions, and follows it into the executor", async () => {
    const greet = await post("在吗");
    await o.applier.apply(decision({ messageIds: [greet], action: "reply", replyKind: "smalltalk", agentId: "dbg" }));
    await settle();
    const greetTurn = await memberTurn("dbg");
    const greetFlow = (runtime.sessions.get(greetTurn.sessionId)!.input.metadata as { flow: { assembly?: { intent?: string; stance?: string } } }).flow;
    expect(greetFlow.assembly).toMatchObject({ intent: "reply", stance: "reply" });
    runtime.finish(greetTurn.sessionId, "completed");
    await settle();

    const work = await post("给登录页加一个导出按钮");
    await o.applier.apply(decision({ messageIds: [work], action: "answer", agentId: "dbg" }));
    await settle();
    const workTurn = await memberTurn("dbg");
    const memberFlow = (runtime.sessions.get(workTurn.sessionId)!.input.metadata as { flow: { assembly?: { intent?: string; stance?: string } } }).flow;
    expect(memberFlow.assembly).toMatchObject({ intent: "single-unit", stance: "owner" });
    const opened = await tool(workTurn, "thread.start", { title: "导出按钮", brief: "给登录页加一个导出按钮" });
    const exec = runtime.sessions.get(await threadSession(opened.threadId as string))!.input;
    expect(exec.metadata).toMatchObject({
      flow: { role: "executor", assembly: { intent: "single-unit", stance: "owner", enableLoop: false, goal: "none" } },
    });
    expect((await repo.getThread(CH, opened.threadId as string))?.view.mode).toBe("chat");
  });

  it("runs a requested Swarm in one Super executor and waits for its verified workers", async () => {
    const messageId = await post("用 Super 并行分别调查登录和导出");
    await o.applier.apply(decision({ messageIds: [messageId], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    
    await expect(tool(turn, "thread.start", {
      title: "并行调查", brief: "调查登录和导出并汇总", to: { agentId: "ver" },
    })).rejects.toThrow(/互相通信/);
    const opened = await tool(turn, "thread.start", { title: "并行调查", brief: "调查登录和导出并汇总" });
    expect(opened.mode).toBe("super");
    const threadId = opened.threadId as string;
    const sessionId = await threadSession(threadId);
    const executor = runtime.sessions.get(sessionId)!;
    expect(executor.input.metadata.flow).toMatchObject({ assembly: { swarm: true, stance: "coordinator" } });
    const first = { sessionId, runId: executor.runs[0]!.runId };
    const checks = [{ id: "regression-test", command: "vitest run", status: "passed" }];

    const lanes = [{ id: "login" }, { id: "export" }, { id: "verify" }];
    executor.input.metadata.superGraph = { phase: "running", nodes: lanes, verifyNodeId: "verify" };
    runtime.finish(sessionId, "completed");
    await settle();
    expect((await repo.getThread(CH, threadId))?.view.status).toBe("running");
    expect((await repo.getThread(CH, threadId))?.memberAgent?.settledRuns).toEqual([]);

    const final = await runtime.submit(sessionId, "Super 验证已结束", "super-parent-wake:swarm", { mode: "turn", origin: "agent" });
    const last = { sessionId, runId: final.runId };
    executor.input.metadata.superGraph = { phase: "done", nodes: [lanes[0], lanes[2]], verifyNodeId: "verify" };
    executor.input.metadata.superGraph = { phase: "done", nodes: lanes, verifyNodeId: "verify" };
    await expect(seedResult(threadId, { outcome: "done", conclusion: "调查完毕", checks })).resolves.toMatchObject({ outcome: "done" });
    runtime.finish(sessionId, "completed");
    await settle();
    const finished = await repo.getThread(CH, threadId);
    expect(finished?.view).toMatchObject({ status: "completed", latestOutcome: "done" });
    expect(finished?.view.userIntervened).toBeFalsy();
  });

  it("starts a goal-mode executor when the user asks to drive a predicate to green", async () => {
    const m1 = await post("做到测绿为止，复现消失再收");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    expect((runtime.sessions.get(turn.sessionId)!.input.metadata as { flow: { assembly?: { intent?: string; enableLoop?: boolean } } }).flow.assembly).toMatchObject({
      intent: "sustained-predicate",
      enableLoop: true,
    });
    const opened = await tool(turn, "thread.start", { title: "测绿", brief: "做到测绿为止，复现消失再收" });
    const record = await repo.getThread(CH, opened.threadId as string);
    expect(record?.view.mode).toBe("goal");
    expect(runtime.sessions.get(record!.view.rootSessionId)!.input.metadata).toMatchObject({
      flow: { role: "executor", assembly: { intent: "sustained-predicate", stance: "owner", enableLoop: true, goal: "start" } },
    });
  });

  it("keeps write access with the owner and marks a review turn as an independent reviewer", async () => {
    const m1 = await post("帮我看看这次改动有没有风险");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "rev" }));
    await settle();
    const turn = await memberTurn("rev");
    expect((runtime.sessions.get(turn.sessionId)!.input.metadata as { flow: { assembly?: { stance?: string } } }).flow.assembly).toMatchObject({
      intent: "independent-proof",
      stance: "reviewer",
    });
    const opened = await tool(turn, "thread.start", { title: "评审", brief: "审一下改动" });
    expect(runtime.sessions.get(await threadSession(opened.threadId as string))!.input.metadata).toMatchObject({
      flow: { role: "executor", assembly: { stance: "reviewer", intent: "independent-proof" } },
    });
  });

  it("creates a recurring task from direct chat, persists pause across restart and delivers once in its chosen workspace", async () => {
    const id = "dm_schedule";
    const owner = members[0]!;
    await ledger.createChannel({ channel: { id, projectId: "p1", kind: "direct", name: owner.name, memberCap: 1 }, members: [owner] });
    const service = new FlowChannelService({ ledger, signals: new FlowSignalBus() });
    const { messageId } = await service.postMessage(id, { clientMessageId: "schedule", text: "每分钟提醒我检查结算", projectId: "p2" });
    await o.applier.apply({ ...decision({ action: "answer", agentId: owner.agentId, messageIds: [messageId] }), channelId: id });
    await settle();
    const { sessionId } = (await o.members!.sessions.get(id, owner.agentId))!;
    const turn = { sessionId, runId: runtime.sessions.get(sessionId)!.runs.at(-1)!.runId };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now();
      const spec = { at: new Date(start + 60_000).toISOString(), sourceMessageId: messageId, instruction: "提醒我检查结算", mode: "remind", intervalSec: 60 };
      const result = await tool(turn, "thread.schedule", spec);
      expect(await tool(turn, "thread.schedule", spec)).toEqual(result);
      await expect(tool(turn, "thread.schedule", { ...spec, sourceMessageId: "outside" })).rejects.toThrow();
      const key = String(result.key);
      await tool(turn, "flow.post", { text: "已安排，每分钟提醒你检查结算。", replyTo: [messageId] });
      const paused = await o.members!.setScheduleEnabled(id, id, key, false);
      expect(paused.tasks).toEqual([expect.objectContaining({ enabled: false, instruction: spec.instruction })]);
      await o.stop();
      vi.setSystemTime(start + 180_000);
      await boot();
      const room = await ledger.getChannel(id);
      const ticks = async () => (await o.members!.inbox.get(id, owner.agentId)).entries.filter(e => e.scheduled);
      await o.members!.sweep([room]);
      expect(await ticks()).toEqual([]);
      const resumed = await o.members!.setScheduleEnabled(id, id, key, true);
      expect(resumed.tasks[0]?.until).toBe(new Date(start + 240_000).toISOString());
      vi.setSystemTime(start + 240_000);
      await Promise.all([o.members!.sweep([room]), o.members!.sweep([room])]);
      expect(await ticks()).toEqual([expect.objectContaining({ text: spec.instruction, replyOnly: true, projectId: "p2" })]);
      expect((await service.memberPool(id, owner)).schedules[0]?.tasks[0]?.until).toBe(new Date(start + 300_000).toISOString());
    } finally {
      vi.useRealTimers();
    }
  });

  it("delivers a one-time chat task after an interrupted inbox write without running it twice", async () => {
    const id = await post("一小时后执行结算检查", undefined, "p2");
    await o.applier.apply(decision({ action: "answer", agentId: "dbg", messageIds: [id] }));
    await settle();
    const turn = await memberTurn("dbg");
    const due = Date.now() + 3_600_000;
    const request = { sourceMessageId: id, at: new Date(due).toISOString(), instruction: "执行结算检查" };
    await tool(turn, "thread.schedule", request);
    const { boards, inbox, schedules } = o.members!;
    const before = await boards.get(CH, "dbg");
    vi.spyOn(inbox, "enqueue").mockRejectedValueOnce(new Error("offline"));
    await expect(schedules.tick(CH, "dbg", before, due, new Map())).rejects.toThrow("offline");
    const claimed = await boards.get(CH, "dbg");
    expect(claimed.waits).toEqual([]);
    expect(claimed.pendingTimers).toHaveLength(1);
    await schedules.tick(CH, "dbg", claimed, due + 10_000, new Map());
    await schedules.tick(CH, "dbg", claimed, due + 20_000, new Map());
    expect((await inbox.get(CH, "dbg")).entries.filter(e => e.scheduled)).toEqual([
      expect.objectContaining({ text: "执行结算检查", projectId: "p2", workId: expect.any(String) }),
    ]);
    await tool(turn, "thread.schedule", request);
    expect((await boards.get(CH, "dbg")).waits).toEqual([]);
  });

  it("registers a predicate-bound wait, re-arms it on a quiet heartbeat, and cancels it on request", async () => {
    const m1 = await post("做到测绿为止");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    const threadId = (await tool(turn, "thread.start", { title: "测绿", brief: "做到测绿为止" })).threadId as string;
    const registered = await tool(turn, "thread.wait", {
      threadIds: [threadId],
      timeoutSec: 60,
      predicate: "测试全绿",
      deadlineSec: 7200,
    });
    expect(registered).toMatchObject({ waiting: [threadId], predicate: "测试全绿", periodic: true, intervalSec: 60 });
    expect(Date.parse(String(registered.deadlineAt))).toBeGreaterThan(Date.parse(String(registered.until)));
    const stored = (await o.members!.boards.get(CH, "dbg")).waits;
    expect(stored).toHaveLength(1);
    expect(stored[0]?.predicate).toBe("测试全绿");

    const due = new Date(Date.now() - 1000).toISOString();
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await o.members!.boards.update(CH, "dbg", (board) => ({
      ...board,
      waits: board.waits.map((wait) => ({ ...wait, until: due, deadlineAt: later, intervalSec: 60 })),
    }));
    await o.members!.sweep([await ledger.getChannel(CH)]);
    const rearmed = (await o.members!.boards.get(CH, "dbg")).waits;
    expect(rearmed).toHaveLength(1);
    expect(Date.parse(rearmed[0]!.until)).toBeGreaterThan(Date.now() - 1000);
    const timers = (await o.members!.inbox.get(CH, "dbg")).entries.filter((entry) => entry.kind === "timer" && entry.quietToUser);
    expect(timers.length).toBeGreaterThan(0);
    expect(timers.at(-1)?.text).toContain("不要对用户说话");
    expect(timers.at(-1)?.text).toContain("测试全绿");

    await tool(turn, "thread.wait", { threadIds: [threadId], cancel: true });
    expect((await o.members!.boards.get(CH, "dbg")).waits).toEqual([]);
  });

  it("wakes a wait early when checks change, and drops it when the thread is closed", async () => {
    const m1 = await post("盯住这次检查");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    const threadId = (await tool(turn, "thread.start", { title: "检查", brief: "盯住这次检查" })).threadId as string;
    await tool(turn, "thread.wait", { threadIds: [threadId], timeoutSec: 3600, predicate: "CI 变绿" });
    const until = new Date(Date.now() + 3_600_000).toISOString();
    await o.members!.boards.update(CH, "dbg", (board) => ({
      ...board,
      waits: board.waits.map((wait) => ({ ...wait, until, evidenceKey: "stale" })),
    }));
    await o.members!.results.put(CH, {
      threadId,
      runId: "run_ci",
      sessionId: await threadSession(threadId),
      outcome: "done",
      conclusion: "检查已通过。",
      changes: [],
      checks: [{ id: "ci", command: "vitest", status: "passed" }],
      risks: [],
      questions: [],
      at: new Date().toISOString(),
    });
    await o.members!.sweep([await ledger.getChannel(CH)]);
    expect((await o.members!.boards.get(CH, "dbg")).waits).toEqual([]);
    const woken = (await o.members!.inbox.get(CH, "dbg")).entries.filter((entry) => entry.kind === "timer");
    expect(woken.at(-1)?.text).toContain("有新结果或检查变化");
    expect(woken.at(-1)?.quietToUser).toBe(true);

    await tool(turn, "thread.wait", { threadIds: [threadId], timeoutSec: 60, predicate: "收尾" });
    expect((await o.members!.boards.get(CH, "dbg")).waits).toHaveLength(1);
    await expect(tool(turn, "thread.close", { threadId })).rejects.toMatchObject({ code: "VALIDATION" });
    await executorDelivers(threadId, { outcome: "done", conclusion: "检查通过。", checks: [{ id: "regression-test", command: "vitest", status: "passed" }] });
    await tool(turn, "thread.close", { threadId });
    expect((await o.members!.boards.get(CH, "dbg")).waits).toEqual([]);
  });
  describe("flow.post ask", () => {
    const askCards = async () => (await events()).filter((e) => e.type === "card.posted" && e.payload.card.kind === "choice");

    async function askAsDbg(): Promise<{ turn: { sessionId: string; runId: string }; m1: string }> {
      const m1 = await post("主题怎么选？");
      await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
      await settle();
      const turn = await memberTurn("dbg");
      await tool(turn, "flow.post", {
        text: "需要你定一下主题。",
        replyTo: [m1],
        ask: [{ id: "theme", label: "用哪个主题？", options: ["浅色", "暗色"] }],
      });
      return { turn, m1 };
    }

    it("creates a choice card whose answer channel accepts a hand-filled answer", async () => {
      await askAsDbg();
      const posts = await askCards();
      expect(posts).toHaveLength(1);
      const cardEvent = posts[0]!;
      const card = (await repo.getCard(cardEvent.channelId, (cardEvent as { payload: { card: { cardId: string } } }).payload.card.cardId))!.card;
      expect(card).toMatchObject({
        kind: "choice",
        state: "open",
        data: {
          question: "用哪个主题？",
          options: ["浅色", "暗色"],
          questions: [{ id: "theme", type: "single_select", options: [{ value: "浅色" }, { value: "暗色" }] }],
        },
      });
      
      const response = await o.handleCardAction(cardEvent.channelId, card.cardId, {
        action: "answer", answers: { theme: "跟随系统" }, expectedRevision: card.revision, actionId: "own-1",
      });
      expect(response.card.state).toBe("resolved");
    });

    it("resolves the card on answer, hands the answer back to the posting bot and wakes it", async () => {
      const { m1 } = await askAsDbg();
      await endTurn("dbg");
      const [posted0] = await askCards();
      const cardId = (posted0 as { payload: { card: { cardId: string } } }).payload.card.cardId;
      const card = (await repo.getCard(posted0!.channelId, cardId))!.card;
      const runsBefore = runtime.sessions.get((await o.members!.sessions.get(CH, "dbg"))!.sessionId)!.runs.length;
      const response = await o.handleCardAction(posted0!.channelId, cardId, {
        action: "pick", option: 1, expectedRevision: card.revision, actionId: "pick-1",
      });
      await settle();
      expect(response.card).toMatchObject({ state: "resolved", resolution: "pick:1" });
      const inbox = await o.members!.inbox.get(CH, "dbg");
      expect(inbox.entries.some((e) => e.text.includes("暗色") && e.text.includes("用哪个主题？"))).toBe(true);
      const runsAfter = runtime.sessions.get((await o.members!.sessions.get(CH, "dbg"))!.sessionId)!.runs.length;
      expect(runsAfter).toBeGreaterThan(runsBefore);
      expect(m1).toBeTruthy();
    });
  });
});

describe("flow.post user-visible destination", () => {
  it("writes a user-visible result onto a newly ensured direct, not the container", async () => {
    const m1 = await post("请阿澈看一下登录");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    const turn = await memberTurn("dbg");
    await tool(turn, "flow.post", { text: "我先复现了白屏。", replyTo: [m1] });
    const containerPosts = (await ledger.read({ channelId: CH, after: 0, limit: 500 })).events.filter(
      (event) => event.type === "message.posted" && event.actor.kind === "agent" && !event.payload.peer,
    );
    expect(containerPosts).toEqual([]);
    const directs = (await ledger.listChannels()).filter((channel) => channel.kind === "direct");
    expect(directs).toHaveLength(1);
    expect(directs[0]?.id).toMatch(/^flw_dm_/);
    const visible = (await ledger.read({ channelId: directs[0]!.id, after: 0, limit: 50 })).events.filter(
      (event): event is Extract<FlowEvent, { type: "message.posted" }> => event.type === "message.posted" && event.actor.kind === "agent",
    );
    expect(visible.some((event) => event.payload.text === "我先复现了白屏。")).toBe(true);
  });

  it("reuses an existing member direct instead of falling back to the container", async () => {
    await ledger.createChannel({
      channel: { id: "d_dbg", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 1 },
      members: [members[0]!],
    });
    const m1 = await post("再看一下设置页");
    await o.applier.apply(decision({ messageIds: [m1], action: "answer", agentId: "dbg" }));
    await settle();
    await tool(await memberTurn("dbg"), "flow.post", { text: "设置页我也看了。", replyTo: [m1] });
    const containerPosts = (await ledger.read({ channelId: CH, after: 0, limit: 500 })).events.filter(
      (event) => event.type === "message.posted" && event.actor.kind === "agent" && !event.payload.peer,
    );
    expect(containerPosts).toEqual([]);
    const visible = (await ledger.read({ channelId: "d_dbg", after: 0, limit: 50 })).events.filter(
      (event): event is Extract<FlowEvent, { type: "message.posted" }> => event.type === "message.posted" && event.actor.kind === "agent",
    );
    expect(visible.some((event) => event.payload.text === "设置页我也看了。")).toBe(true);
  });
});
