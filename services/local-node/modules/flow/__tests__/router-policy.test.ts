import { describe, expect, it } from "vitest";
import type { FlowMember, FlowThread } from "../../../../../packages/contracts/flow.js";
import { flowRouteModelOutputSchema, type FlowRouteModelOutput } from "../flow-schema.js";
import {
  fallbackDecisions,
  flowRouteModeFromText,
  flowRouteModeOf,
  mentionedMembers,
  parseControlCommand,
  parseControlWord,
  planFastPath,
  ruleDecisions,
  validateModelOutput,
  type FlowRouteContext,
  type FlowRouteMessage,
} from "../router-policy.js";

const member = (agentId: string, name: string, role: string, joinedSeq = 0): FlowMember => ({ agentId, name, role, hue: 0, joinedSeq });
const thread = (id: string, ownerAgentId: string, status: FlowThread["status"], updatedAt = "2026-11-12T00:00:00Z"): FlowThread => ({
  id, channelId: "ch", projectId: "p", ownerAgentId, rootSessionId: `s_${id}`, title: id, brief: "", status, revision: 1, createdAt: updatedAt, updatedAt,
});
const msg = (messageId: string, text: string, extra: Partial<FlowRouteMessage> = {}): FlowRouteMessage => ({ messageId, seq: Number(messageId.replace(/\D/g, "")) || 1, text, ...extra });

const members = [member("a1", "阿澈", "前端"), member("a2", "小北", "后端", 1)];
const group = (threads: FlowThread[]): FlowRouteContext => ({ channelId: "ch", channelKind: "container", members, threads, candidateRoles: ["前端", "后端"] });
const direct = (threads: FlowThread[]): FlowRouteContext => ({ channelId: "dm", channelKind: "direct", members: [members[0]!], threads, candidateRoles: ["前端"] });
const workspaces = [
  { id: "ws_chatbot", name: "智能客服", repos: ["hp-chatbot-server"] },
  { id: "ws_harness", name: "synax-harness", repos: ["synax-harness"] },
  { id: "ws_finance", name: "ukpp", repos: ["hp-finance-server"] },
];

const roomy = (threads: FlowThread[] = []): FlowRouteContext => ({ ...group(threads), workspaces });





const modelled = (decisions: Array<Record<string, unknown>>): FlowRouteModelOutput =>
  ({ decisions } as unknown as FlowRouteModelOutput);

describe("helpers", () => {
  it("parses mentions and pure control words", () => {
    expect(mentionedMembers("@阿澈 看下这个 @nobody", members).map((m) => m.agentId)).toEqual(["a1"]);
    expect(parseControlWord("@阿澈 暂停！")).toBe("pause");
    expect(parseControlWord("停止")).toBe("stop");
    expect(parseControlWord("暂停一下顺便改个颜色")).toBeNull();
  });

  it("reads a command meant for everyone", () => {
    expect(parseControlCommand("大家先暂停一下")).toEqual({ control: "pause", all: true });
    expect(parseControlCommand("全部继续")).toEqual({ control: "resume", all: true });
    expect(parseControlCommand("都停下吧")).toEqual({ control: "stop", all: true });
    expect(parseControlCommand("先暂停")).toEqual({ control: "pause", all: false });
    expect(parseControlCommand("大家都看一下这个报错")).toBeNull();
  });
});

describe("planFastPath", () => {
  it("keeps explicitly requested Swarm slices in one tracked unit", () => {
    const request = msg("m1", "用 Super 并行把互不依赖的登录和导出分开验证");
    const context = { ...direct([thread("old", "a1", "running")]), memberAgent: true };
    const route = planFastPath([request], context);
    expect(route.rest).toEqual([]);
    expect(route.decisions).toEqual([expect.objectContaining({ action: "new_thread", messageIds: ["m1"] })]);
    const mentioned = { ...request, text: `@阿澈 ${request.text}`, mentionAgentIds: ["a1"] };
    expect(planFastPath([mentioned], { ...group(context.threads), memberAgent: true }).decisions)
      .toEqual([expect.objectContaining({ action: "new_thread", agentId: "a1" })]);
    expect(planFastPath([{ ...request, replyToThreadId: "old" }], context).decisions)
      .toEqual([expect.objectContaining({ action: "continue", threadId: "old" })]);
    const divided = validateModelOutput(modelled([
      { messageIds: ["m1"], action: "new_thread", owner: "阿澈", focus: "登录", confidence: 1 },
      { messageIds: ["m1"], action: "new_thread", owner: "阿澈", focus: "导出", confidence: 1 },
    ]), [request], context);
    expect(divided.decisions).toHaveLength(1);
    expect(divided.decisions[0]?.focus).toBeUndefined();
    expect(divided.rejected[0]?.reason).toContain("Swarm coordinator");
  });

  it("leaves independent work for focused routing while preserving explicit continuation", () => {
    const request = msg("m1", "两个互不依赖的单元，分别做登录和导出");
    const context = { ...direct([]), memberAgent: true };
    expect(planFastPath([request], context)).toEqual({ decisions: [], rest: [request] });
    const existing = { ...direct([thread("t1", "a1", "running")]), memberAgent: true };
    expect(planFastPath([{ ...request, replyToThreadId: "t1" }], existing).decisions[0])
      .toMatchObject({ action: "continue", threadId: "t1" });
  });

  it("keeps an external recipient's request in the selected direct and workspace despite an active local thread", () => {
    const ctx = { ...direct([thread("old", "a1", "running")]), memberAgent: true };
    const result = planFastPath([msg("m", "请 @老砚 修复", { mentionAgentIds: ["a2"], projectId: "picked" })], ctx);
    expect(result.decisions).toEqual([expect.objectContaining({ action: "answer", agentId: "a1", projectId: "picked", messageIds: ["m"] })]);
  });

  it("keeps corrections distinct from additions and routes only an unambiguous target immediately", () => {
    const t = thread("t1", "a1", "running");
    const fix = msg("m1", "项目说错了，是 B");
    const addition = msg("m2", "还有一个按钮", { replyToThreadId: "t1" });
    expect(planFastPath([fix, addition], direct([t])).decisions).toMatchObject([
      { threadId: "t1", correction: true, messageIds: ["m1"] },
      { threadId: "t1", messageIds: ["m2"] },
    ]);
    const addressed = msg("m3", "@阿澈，不是 A，是 B");
    expect(planFastPath([addressed], group([t])).decisions[0]).toMatchObject({ threadId: "t1", correction: true });
    expect(planFastPath([fix], direct([t, thread("t2", "a1", "running")])).rest).toEqual([fix]);
  });

  it("continues the replyToThreadId target", () => {
    const r = planFastPath([msg("m1", "再加个按钮", { replyToThreadId: "t1" })], group([thread("t1", "a1", "completed")]));
    expect(r.rest).toEqual([]);
    expect(r.decisions).toEqual([expect.objectContaining({ action: "continue", threadId: "t1", agentId: "a1", source: "fast", messageIds: ["m1"] })]);
  });

  it("continues when the @member has exactly one active thread", () => {
    const ctx = group([thread("t1", "a1", "running"), thread("t2", "a1", "completed")]);
    expect(planFastPath([msg("m1", "@阿澈 颜色再浅一点")], ctx).decisions[0]).toMatchObject({ action: "continue", threadId: "t1" });
    const two = group([thread("t1", "a1", "running"), thread("t2", "a1", "waiting")]);
    expect(planFastPath([msg("m1", "@阿澈 颜色再浅一点")], two).rest).toHaveLength(1);
  });

  it("opens a new thread in a direct channel without active threads", () => {
    const r = planFastPath([msg("m1", "写个登录页")], direct([thread("t0", "a1", "completed")]));
    expect(r.decisions).toEqual([expect.objectContaining({ action: "new_thread", agentId: "a1", role: "前端", source: "fast" })]);
    
    expect(planFastPath([msg("m1", "写个登录页")], direct([thread("t1", "a1", "running")])).rest).toHaveLength(1);
  });

  it("applies one command to everyone's work, or to every addressed member's", () => {
    const ctx = group([thread("t1", "a1", "running"), thread("t2", "a2", "waiting"), thread("t3", "a2", "completed")]);
    const all = planFastPath([msg("m1", "大家先暂停一下")], ctx);
    expect(all.rest).toEqual([]);
    expect(all.decisions.map((d) => [d.action, d.control, d.threadId])).toEqual([["control", "pause", "t1"], ["control", "pause", "t2"]]);
    const two = planFastPath([msg("m1", "停止", { mentionAgentIds: ["a1", "a2"] })], ctx);
    expect(two.decisions.map((d) => d.threadId)).toEqual(["t1", "t2"]);
    
    expect(planFastPath([msg("m1", "暂停")], ctx).rest).toHaveLength(1);
  });

  it("maps a pure control word with a unique target", () => {
    const ctx = group([thread("t1", "a1", "running"), thread("t2", "a2", "completed")]);
    expect(planFastPath([msg("m1", "暂停")], ctx).decisions[0]).toMatchObject({ action: "control", control: "pause", threadId: "t1" });
    const ambiguous = group([thread("t1", "a1", "running"), thread("t2", "a2", "running")]);
    expect(planFastPath([msg("m1", "停止")], ambiguous).rest).toHaveLength(1);
    expect(planFastPath([msg("m1", "@小北 停止")], ambiguous).decisions[0]).toMatchObject({ control: "stop", threadId: "t2" });
  });

  it("merges several messages for the same target into one decision", () => {
    const ctx = group([thread("t1", "a1", "running")]);
    const r = planFastPath([msg("m1", "a", { replyToThreadId: "t1" }), msg("m2", "b", { replyToThreadId: "t1" })], ctx);
    expect(r.decisions).toHaveLength(1);
    expect(r.decisions[0]!.messageIds).toEqual(["m1", "m2"]);
  });

  it("answers chitchat on the instant path instead of opening work", () => {
    const r = planFastPath([msg("m1", "在吗")], direct([]));
    expect(r.rest).toEqual([]);
    expect(r.decisions[0]).toMatchObject({ action: "reply", replyKind: "smalltalk", source: "fast" });
  });
});

describe("validateModelOutput", () => {
  const ctx = group([thread("t1", "a1", "running"), thread("t2", "a2", "completed")]);
  const batch = [msg("m1", "x"), msg("m2", "y")];

  it("accepts valid decisions and keeps focus as an annotation", () => {
    const r = validateModelOutput({ decisions: [
      { messageIds: ["m1"], action: "continue", threadId: "t1", stopFirst: true, focus: " 颜色 ", confidence: 0.9 },
      { messageIds: ["m2"], action: "new_thread", role: "后端", confidence: 0.8 },
    ] }, batch, ctx);
    expect(r.rejected).toEqual([]);
    expect(r.uncovered).toEqual([]);
    expect(r.decisions[0]).toMatchObject({ action: "continue", threadId: "t1", stopFirst: true, focus: "颜色", source: "model" });
    expect(r.decisions[1]).toMatchObject({ action: "new_thread", role: "后端", agentId: "a2" });
  });

  it("rejects foreign message IDs, unknown threads/roles, bad stopFirst and disallowed status", () => {
    const r = validateModelOutput({ decisions: [
      { messageIds: ["m1", "evil"], action: "continue", threadId: "t1", confidence: 1 },
      { messageIds: ["m1"], action: "continue", threadId: "t999", confidence: 1 },
      { messageIds: ["m1"], action: "new_thread", role: "管理员", confidence: 1 },
      { messageIds: ["m2"], action: "new_thread", stopFirst: true, confidence: 1 },
      { messageIds: ["m2"], action: "control", control: "pause", threadId: "t2", confidence: 1 },
    ] }, batch, ctx);
    expect(r.decisions).toEqual([]);
    expect(r.rejected.map((x) => x.reason)).toEqual([
      expect.stringContaining("outside batch"),
      expect.stringContaining("not a candidate"),
      expect.stringContaining("role not a candidate"),
      expect.stringContaining("stopFirst"),
      expect.stringContaining("not allowed"),
    ]);
    expect(r.uncovered).toEqual(["m1", "m2"]);
  });

  it("reports uncovered messages and keeps a low-confidence continue on the same thread", () => {
    const r = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "continue", threadId: "t1", confidence: 0.2 }] }, batch, ctx);
    expect(r.decisions[0]).toMatchObject({ action: "continue", threadId: "t1", messageIds: ["m1"] });
    expect(r.uncovered).toEqual(["m2"]);
  });

  it("lets each member act on one message in their own way", () => {
    const one = [msg("m1", "阿澈接着改页面，小北看下导出接口，有问题说")];
    const r = validateModelOutput({ decisions: [
      { messageIds: ["m1"], action: "continue", threadId: "t1", confidence: 0.9 },
      { messageIds: ["m1"], action: "new_thread", owner: "小北", confidence: 0.9 },
      { messageIds: ["m1"], action: "reply", replyKind: "smalltalk", owner: "小北", replyText: "好，我看看", confidence: 0.9 },
    ] }, one, ctx);
    expect(r.rejected).toEqual([]);
    expect(r.decisions.map((d) => [d.action, d.agentId])).toEqual([["continue", "a1"], ["new_thread", "a2"], ["reply", "a2"]]);
  });

  it("carries the workflow mode a new_thread decision asked for", () => {
    const r = validateModelOutput(modelled([
      { messageIds: ["m1"], action: "new_thread", role: "前端", mode: " Goal ", confidence: 0.9 },
    ]), batch, ctx);
    expect(r.rejected).toEqual([]);
    expect(r.decisions[0]).toMatchObject({ action: "new_thread", mode: "goal" });
    expect(flowRouteModeOf(r.decisions[0]!)).toBe("goal");
  });

  it("treats a mode word that is not a mode as no mode at all", () => {
    const r = validateModelOutput(modelled([
      { messageIds: ["m1"], action: "new_thread", role: "前端", mode: "deep", confidence: 0.9 },
    ]), batch, ctx);
    expect(r.rejected).toEqual([]);
    expect(r.decisions[0]).not.toHaveProperty("mode");
    expect(flowRouteModeOf(r.decisions[0]!)).toBeUndefined();
  });

  it("ignores a mode on the actions that open no session", () => {
    const r = validateModelOutput(modelled([
      { messageIds: ["m1"], action: "continue", threadId: "t1", mode: "goal", confidence: 0.9 },
    ]), batch, ctx);
    expect(r.decisions[0]).toMatchObject({ action: "continue", threadId: "t1" });
    expect(r.decisions[0]).not.toHaveProperty("mode");
    expect(flowRouteModeOf(r.decisions[0]!)).toBeUndefined();
  });

  it("gives one member at most one new session per message", () => {    const r = validateModelOutput({ decisions: [
      { messageIds: ["m1"], action: "new_thread", owner: "小北", confidence: 0.9 },
      { messageIds: ["m1"], action: "new_thread", owner: "小北", confidence: 0.9 },
    ] }, [msg("m1", "看下导出接口")], ctx);
    expect(r.decisions).toHaveLength(1);
    expect(r.rejected.map((x) => x.reason)).toEqual([expect.stringContaining("one piece of work per message")]);
  });

  it("applies continue and control to many threads through scope or threadIds", () => {
    const wide = group([thread("t1", "a1", "running"), thread("t2", "a2", "waiting"), thread("t3", "a2", "completed")]);
    const one = [msg("m1", "都补充一下：统一用 TypeScript")];
    const all = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "continue", scope: "all", confidence: 0.9 }] }, one, wide);
    expect(all.decisions.map((d) => d.threadId)).toEqual(["t1", "t2"]);
    const listed = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "control", control: "stop", threadIds: ["t1", "t2"], confidence: 0.9 }] }, one, wide);
    expect(listed.decisions.map((d) => [d.action, d.control, d.threadId])).toEqual([["control", "stop", "t1"], ["control", "stop", "t2"]]);
    
    const mine = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "control", control: "pause", scope: "all", confidence: 0.9 }] }, [msg("m1", "@小北 停一下")], wide);
    expect(mine.decisions.map((d) => d.threadId)).toEqual(["t2"]);
    const none = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "control", control: "resume", scope: "all", confidence: 0.9 }] }, one, wide);
    expect(none.rejected.map((x) => x.reason)).toEqual([expect.stringContaining("matched no thread")]);
  });

  it("reads threadId lists and \"all\" written into threadId", () => {
    const parsed = flowRouteModelOutputSchema.parse({ decisions: [
      { messageIds: ["m1"], action: "control", control: "pause", threadId: "all" },
      { messageIds: ["m1"], action: "continue", threadId: ["t1", "t2"] },
    ] });
    expect(parsed.decisions[0]).toMatchObject({ scope: "all" });
    expect(parsed.decisions[0]!.threadId).toBeUndefined();
    expect(parsed.decisions[1]).toMatchObject({ threadIds: ["t1", "t2"] });
  });

  it("reads a workspace list the model wrote into workspace as candidates", () => {
    const parsed = flowRouteModelOutputSchema.parse({ decisions: [
      { messageIds: ["m1"], action: "new_thread", workspace: ["w1", "w2"] },
      { messageIds: ["m1"], action: "new_thread", workspaces: ["w3"] },
    ] });
    expect(parsed.decisions[0]).toMatchObject({ workspaceCandidates: ["w1", "w2"] });
    expect(parsed.decisions[0]!.workspace).toBeUndefined();
    expect(parsed.decisions[1]).toMatchObject({ workspaceCandidates: ["w3"] });
  });

  it("lets several members reply to one message, once each", () => {
    const one = [msg("m1", "你们都在吗")];
    const r = validateModelOutput({ decisions: [
      { messageIds: ["m1"], action: "reply", replyKind: "smalltalk", owner: "阿澈", replyText: "在", confidence: 0.9 },
      { messageIds: ["m1"], action: "reply", replyKind: "smalltalk", owner: "小北", replyText: "我也在", confidence: 0.9 },
      { messageIds: ["m1"], action: "reply", replyKind: "smalltalk", owner: "小北", replyText: "重复", confidence: 0.9 },
    ] }, one, ctx);
    expect(r.decisions.map((d) => [d.agentId, d.replyText])).toEqual([["a1", "在"], ["a2", "我也在"]]);
    expect(r.rejected).toHaveLength(1);
  });

  it("allows one session per addressed member or per focused part", () => {
    const addressed = validateModelOutput({ decisions: [
      { messageIds: ["m1"], action: "new_thread", owner: "阿澈", confidence: 0.9 },
      { messageIds: ["m1"], action: "new_thread", owner: "小北", confidence: 0.9 },
    ] }, [msg("m1", "@阿澈 @小北 各自评估一下")], ctx);
    expect(addressed.decisions.map((d) => d.agentId)).toEqual(["a1", "a2"]);
    const split = validateModelOutput({ decisions: [
      { messageIds: ["m1"], action: "new_thread", owner: "阿澈", focus: "页面", confidence: 0.9 },
      { messageIds: ["m1"], action: "new_thread", owner: "小北", focus: "接口", confidence: 0.9 },
    ] }, [msg("m1", "改下登录页，再加个导出接口")], ctx);
    expect(split.decisions).toHaveLength(2);
  });

  it("routes the work to the workspace the model read out of the message", () => {
    const byRepo = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", owner: "阿澈", workspace: "hp-chatbot-server", confidence: 0.9 }] }, [msg("m1", "把登录页改成深色")], roomy());
    expect(byRepo.decisions[0]).toMatchObject({ action: "new_thread", projectId: "ws_chatbot" });
  });

  it("asks the user when several workspaces could be meant", () => {
    const r = validateModelOutput(modelled([{ messageIds: ["m1"], action: "new_thread", owner: "阿澈", mode: "goal", workspaceCandidates: ["w1", "w2"], confidence: 0.6 }]), [msg("m1", "把登录页改成深色")], roomy());
    expect(r.decisions).toEqual([expect.objectContaining({
      action: "clarify",
      agentId: "a1",
      pendingMode: "goal",
      candidateProjects: [
        { id: "ws_chatbot", name: "智能客服" },
        { id: "ws_harness", name: "synax-harness" },
      ],
    })]);
  });

  it("accepts one owner-only reply per member and keeps independent work on the same message", () => {
    const model = modelled([
      { messageIds: ["m1"], action: "reply", owner: "阿澈", confidence: 1 },
      { messageIds: ["m1"], action: "new_thread", owner: "阿澈", confidence: 1 },
      { messageIds: ["m1"], action: "reply", owner: "小北", confidence: 1, replyText: "忽略这句代写" },
      { messageIds: ["m1"], action: "reply", owner: "阿澈", confidence: 1 },
    ]);
    const result = validateModelOutput(model, [msg("m1", "你们都在吗？阿澈顺便查登录页")], { ...group([]), memberAgent: true });
    expect(result.decisions.map((d) => [d.action, d.agentId, d.replyText])).toEqual([
      ["reply", "a1", undefined], ["new_thread", "a1", undefined], ["reply", "a2", undefined],
    ]);
    expect(result.rejected[0]?.reason).toContain("already has a reply");
  });

  it("never asks for, or overrides, a workspace the user already picked", () => {
    const asked = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", workspaceCandidates: ["w1", "w2"], confidence: 0.6 }] }, [msg("m1", "把登录页改成深色", { projectId: "ws_harness" })], roomy());
    expect(asked.decisions[0]).toMatchObject({ action: "new_thread", projectId: "ws_harness" });
    const replaced = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", workspace: "w1", confidence: 0.9 }] }, [msg("m1", "把登录页改成深色", { projectId: "ws_harness" })], roomy());
    expect(replaced.decisions[0]).toMatchObject({ action: "new_thread", projectId: "ws_harness" });
  });

  it("keeps the workspace a message names over offered candidates", () => {
    const r = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", workspaceCandidates: ["w1", "w2"], confidence: 0.6 }] }, [msg("m1", "智能客服的登录页改成深色")], roomy());
    expect(r.decisions[0]).toMatchObject({ action: "new_thread", projectId: "ws_chatbot" });
  });

  it("drops a decision that offers a workspace nobody has", () => {
    const r = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", workspaceCandidates: ["w1", "w9"], confidence: 0.6 }] }, [msg("m1", "改个颜色")], roomy());
    expect(r.rejected.map((x) => x.reason)).toEqual([expect.stringContaining("workspace not a candidate: w9")]);
  });

  it("turns clarify with fewer than two candidates into new_thread", () => {
    const one = validateModelOutput({ decisions: [{ messageIds: ["m1", "m2"], action: "clarify", candidateThreadIds: ["t1"], confidence: 0.5 }] }, batch, ctx);
    expect(one.decisions[0]!.action).toBe("new_thread");
    const two = validateModelOutput({ decisions: [{ messageIds: ["m1", "m2"], action: "clarify", candidateThreadIds: ["t1", "t2"], confidence: 0.5 }] }, batch, ctx);
    expect(two.decisions[0]).toMatchObject({ action: "clarify", candidateThreadIds: ["t1", "t2"] });
  });
});

describe("workspace on the instant path", () => {
  it("leaves a mentioned member's undecided workspace to the model", () => {
    const r = planFastPath([msg("m1", "@阿澈 把登录页改成深色")], roomy());
    expect(r.decisions).toEqual([]);
    expect(r.rest.map((m) => m.messageId)).toEqual(["m1"]);
    
    const named = planFastPath([msg("m1", "@阿澈 改 hp-chatbot-server 的登录页")], roomy());
    expect(named.decisions[0]).toMatchObject({ action: "new_thread", agentId: "a1", projectId: "ws_chatbot" });
    
    const picked = planFastPath([msg("m1", "@阿澈 把登录页改成深色", { projectId: "ws_harness" })], roomy());
    expect(picked.decisions[0]).toMatchObject({ action: "new_thread", projectId: "ws_harness" });
  });

  it("still opens the work instantly when the room hears one workspace", () => {
    const one: FlowRouteContext = { ...group([]), workspaces: [workspaces[0]!] };
    expect(planFastPath([msg("m1", "@阿澈 写个登录页")], one).decisions[0]).toMatchObject({ action: "new_thread", agentId: "a1" });
  });
});

describe("ruleDecisions", () => {
  it("controls everyone's work for a command meant for everyone, else says how to pick", () => {
    const ctx = group([thread("t1", "a1", "running"), thread("t2", "a2", "running")]);
    expect(ruleDecisions([msg("m1", "全部停止")], ctx).map((d) => d.threadId)).toEqual(["t1", "t2"]);
    const bare = ruleDecisions([msg("m1", "停止")], ctx);
    expect(bare).toEqual([expect.objectContaining({ action: "reply", replyText: expect.stringContaining("全部停止") })]);
  });

  it("uses the intent table: chitchat replies, work opens a thread, and a goal starts only when the table says so", () => {
    expect(ruleDecisions([msg("m1", "在吗")], direct([]))[0]).toMatchObject({ action: "reply", replyKind: "smalltalk" });
    expect(ruleDecisions([msg("m1", "写个登录页")], direct([]))[0]).toMatchObject({ action: "new_thread" });
    expect(ruleDecisions([msg("m1", "写个登录页")], direct([]))[0]).not.toHaveProperty("mode");
    expect(ruleDecisions([msg("m1", "做到测绿为止，复现消失再收")], direct([]))[0]).toMatchObject({ action: "new_thread", mode: "goal" });
    expect(flowRouteModeFromText("做到测绿为止，复现消失再收")).toBe("goal");
    expect(flowRouteModeFromText("给登录页加一个导出按钮")).toBeUndefined();
  });
});

describe("fallbackDecisions", () => {
  it("direct: continues the most recent active thread, else new", () => {
    const ctx = direct([thread("old", "a1", "running", "2026-11-11T00:00:00Z"), thread("new", "a1", "waiting", "2026-11-12T00:00:00Z"), thread("done", "a1", "completed", "2026-11-13T00:00:00Z")]);
    expect(fallbackDecisions([msg("m1", "x")], ctx).decisions[0]).toMatchObject({ action: "continue", threadId: "new", source: "fallback" });
    expect(fallbackDecisions([msg("m1", "x")], direct([])).decisions[0]).toMatchObject({ action: "new_thread", source: "fallback" });
  });

  it("group: holds", () => {
    expect(fallbackDecisions([msg("m1", "x"), msg("m2", "y")], group([thread("t1", "a1", "running")]))).toEqual({ decisions: [], held: ["m1", "m2"] });
  });

  it("container: holds like a stored group", () => {
    const ctx = { ...group([thread("t1", "a1", "running")]), channelKind: "container" as const };
    expect(fallbackDecisions([msg("m1", "x"), msg("m2", "y")], ctx)).toEqual({ decisions: [], held: ["m1", "m2"] });
  });
});

describe("workspace routing", () => {
  const workspaces = [
    { id: "ws_harness", name: "synax-harness" },
    { id: "ws_chatbot", name: "智能客服" },
    { id: "ws_prd", name: "【B侧】【PRD】英国生活 / 团购店铺 - 荣汉关联配置功能" },
  ];
  const scoped = (threads: FlowThread[] = []): FlowRouteContext => ({ ...group(threads), workspaces });

  it("runs new work in the workspace the model named", () => {
    const ctx = scoped();
    const byAlias = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", owner: "阿澈", workspace: "w2", confidence: 0.9 }] }, [msg("m1", "客服那边会话不过期")], ctx);
    expect(byAlias.decisions[0]).toMatchObject({ action: "new_thread", projectId: "ws_chatbot" });
    const byName = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", owner: "阿澈", workspace: "智能客服", confidence: 0.9 }] }, [msg("m1", "客服那边会话不过期")], ctx);
    expect(byName.decisions[0]).toMatchObject({ projectId: "ws_chatbot" });
  });

  it("keeps the channel default when the message names no workspace", () => {
    const r = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", owner: "阿澈", confidence: 0.9 }] }, [msg("m1", "改个按钮颜色")], scoped());
    expect(r.decisions[0]!.projectId).toBeUndefined();
  });

  it("drops a decision whose workspace is not a candidate instead of guessing one", () => {
    const r = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", owner: "阿澈", workspace: "某个仓库", confidence: 0.9 }] }, [msg("m1", "x")], scoped());
    expect(r.decisions).toEqual([]);
    expect(r.rejected[0]!.reason).toContain("workspace not a candidate");
    expect(r.uncovered).toEqual(["m1"]);
  });

  it("points the rule path at a workspace the message names in plain text", () => {
    const named = ruleDecisions([msg("m1", "智能客服那边反馈会话一直不过期")], scoped());
    expect(named[0]).toMatchObject({ action: "new_thread", projectId: "ws_chatbot" });
    expect(ruleDecisions([msg("m1", "把团购店铺的关联配置改一下")], scoped())[0]).toMatchObject({ projectId: "ws_prd" });
    expect(ruleDecisions([msg("m1", "三个按钮移动到工作区标题边上")], scoped())[0]!.projectId).toBeUndefined();
  });

  it("leaves an ambiguous text mention on the channel default", () => {
    const twins = { ...scoped(), workspaces: [{ id: "ws_a", name: "智能客服" }, { id: "ws_b", name: "智能客服" }] };
    expect(ruleDecisions([msg("m1", "智能客服那边反馈会话一直不过期")], twins)[0]!.projectId).toBeUndefined();
  });

  it("routes by the repo a workspace holds, in text or from the model", () => {
    const ctx: FlowRouteContext = {
      ...group([]),
      workspaces: [
        { id: "ws_harness", name: "synax-harness", repos: ["jbolt-ai-vue", "jbolt_ai_platform_springboot_customer"] },
        { id: "ws_chatbot", name: "智能客服", repos: ["hp-chatbot-server"] },
      ],
    };
    expect(ruleDecisions([msg("m1", "改一下 jbolt-ai-vue 的登录页")], ctx)[0]).toMatchObject({ projectId: "ws_harness" });
    const byRepo = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "new_thread", owner: "阿澈", workspace: "hp-chatbot-server", confidence: 0.9 }] }, [msg("m1", "x")], ctx);
    expect(byRepo.decisions[0]).toMatchObject({ projectId: "ws_chatbot" });
  });

  it("leaves the workspace alone for continue", () => {
    const ctx = scoped([thread("t1", "a1", "running")]);
    const r = validateModelOutput({ decisions: [{ messageIds: ["m1"], action: "continue", threadId: "t1", workspace: "w2", confidence: 0.9 }] }, [msg("m1", "补充一下")], ctx);
    expect(r.decisions[0]).toMatchObject({ action: "continue", threadId: "t1" });
    expect(r.decisions[0]!.projectId).toBeUndefined();
  });
});
