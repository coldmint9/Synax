import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  FLOW_PEER_PEEK_MAX_CHARS,
  FLOW_PEER_PEEK_MAX_THREADS,
  FLOW_PEER_PEEK_STATUS,
  FLOW_PEER_PEEK_TOOL_ID,
  isUserVisibleFlowEvent,
  type FlowChannelKind,
  type FlowMember,
  type FlowThread,
} from "../../../../../packages/contracts/flow.js";
import { FlowDeliveryAdapter } from "../delivery-adapter.js";
import { FlowSignalBus } from "../flow-signals.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowMemberBoardRepository } from "../member-board-repository.js";
import { FlowMemberInboxService } from "../member-inbox-service.js";
import { FlowMemberVoiceBudget } from "../member-voice.js";
import { FlowPeerMessageService } from "../peer-message-service.js";
import { FlowThreadRepository, type FlowThreadRecord } from "../thread-repository.js";
import { FlowThreadResultRepository } from "../thread-result-repository.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";
import { FLOW_AGENT_TOOL_IDS, flowAgentTools } from "../../agent-runtime/tools/flow-tools.js";
import { READ_ONLY_AUTHORITY_TOOL_IDS, TOOL_PLACEMENTS } from "../../agent-runtime/tool-placement.js";

const A: FlowMember = { agentId: "ag_a", name: "阿澈", role: "前端", hue: 10, joinedSeq: 1 };
const B: FlowMember = { agentId: "ag_b", name: "老砚", role: "后端", hue: 200, joinedSeq: 1 };
const SECRET_NOTE = "笔记：老板生日别说漏";
const SECRET_PROMISE = "承诺：周五前给用户发报告";
const PEER_ORIGINAL = "私下问一句：接口什么时候好";

function record(id: string, status: FlowThread["status"], updatedAt: string, extra: Partial<FlowThread> = {}): FlowThreadRecord {
  return {
    view: {
      id, channelId: "d_b", projectId: "p1", ownerAgentId: "ag_b", rootSessionId: `s_${id}`,
      title: `事项 ${id}`, brief: `简述 ${id}`, status, revision: 1, createdAt: updatedAt, updatedAt, ...extra,
    },
    publishedRevision: 1, projectId: "p1", profileId: "default", prompt: `会话原文 ${id}：完整的用户提示`,
    sessionCreated: true, appliedKeys: [],
  };
}

async function harness() {
  const ledger = new MemoryFlowLedger();
  const repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
  const results = new FlowThreadResultRepository(repo);
  const boards = new FlowMemberBoardRepository(repo, results);
  const inbox = new FlowMemberInboxService({ repo, delivery: new FlowDeliveryAdapter(new FakeFlowRuntime()) });
  const budget = new FlowMemberVoiceBudget();
  const wakes: string[][] = [];
  const escalations: string[] = [];
  const peer = new FlowPeerMessageService({
    repo, boards, inbox, budget,
    membersWithCapability: async () => [],
    threadDigest: async () => null,
    escalate: async (_c, input) => { escalations.push(input.reason); },
    wake: (_c, ids) => { wakes.push(ids); },
    now: () => "2026-12-02T04:00:00.000Z",
  });
  await ledger.createChannel({ channel: { id: "d_a", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 1 }, members: [A] });
  await ledger.createChannel({ channel: { id: "d_b", projectId: "p1", kind: "direct", name: "老砚", memberCap: 1 }, members: [B] });
  
  
  await ledger.createChannel({ channel: { id: "legacy_g", projectId: "p1", kind: "group" as unknown as FlowChannelKind, name: "存量群", memberCap: 4 }, members: [A, B] });
  await ledger.append("legacy_g", [{
    type: "message.posted", actor: { kind: "agent", agentId: "ag_a" },
    payload: { messageId: "m_peer", text: PEER_ORIGINAL, hop: 1, correlationId: "c1", peer: { kind: "request", correlationId: "c1", to: "ag_b" } },
    idempotencyKey: "peer:c1",
  }]);
  await boards.update("d_b", "ag_b", (b) => ({
    ...b, note: SECRET_NOTE,
    commitments: [{ id: "k1", text: SECRET_PROMISE, threadIds: ["t_run"], state: "open", at: "2026-12-02T03:00:00.000Z" }],
  }));
  return { ledger, repo, results, boards, inbox, peer, budget, wakes, escalations };
}

async function heads(ledger: MemoryFlowLedger) {
  return Promise.all((await ledger.listChannels()).map(async (c) => ({ id: c.id, headSeq: c.headSeq, events: (await ledger.read({ channelId: c.id })).events.length })));
}

describe("peer.peek contract (design 2026-12-01 §2.3)", () => {
  it("is no longer marked unimplemented and keeps the §2.3 input shape and caps", () => {
    expect(FLOW_PEER_PEEK_TOOL_ID).toBe("peer.peek");
    expect(FLOW_PEER_PEEK_STATUS).not.toBe("unimplemented");
    expect(FLOW_PEER_PEEK_MAX_THREADS).toBe(5);
    expect(FLOW_PEER_PEEK_MAX_CHARS).toBe(2400);
  });

  it("returns structured summaries for a directory member without waking, writing, or spending budget", async () => {
    const { ledger, repo, results, boards, inbox, peer, budget, wakes, escalations } = await harness();
    await repo.createThread("d_b", record("t_run", "running", "2026-12-02T03:30:00.000Z"));
    await repo.createThread("d_b", record("t_done", "completed", "2026-12-02T02:00:00.000Z", { closedAt: "2026-12-02T02:00:00.000Z" }));
    await repo.createThread("d_a", record("t_other", "running", "2026-12-02T03:40:00.000Z", { ownerAgentId: "ag_a", channelId: "d_a" }));
    await results.put("d_b", {
      threadId: "t_done", runId: "r1", sessionId: "s_t_done", outcome: "done", conclusion: "接口已上线，回归通过",
      changes: [], checks: [], risks: [], questions: [], at: "2026-12-02T02:00:00.000Z",
    });
    const before = await heads(ledger);
    const take = vi.spyOn(budget, "take");
    const append = vi.spyOn(ledger, "append");
    const createChannel = vi.spyOn(ledger, "createChannel");
    const putMeta = vi.spyOn(ledger, "putMeta");
    const inboxCalls = (["get", "enqueue", "pump", "block", "unblock", "batchOf"] as const).map((m) => vi.spyOn(inbox, m));
    const boardCalls = (["get", "update", "handMessages", "markAnswered", "view"] as const).map((m) => vi.spyOn(boards, m));

    const peeked = await peer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_b" } });

    expect(peeked).toMatchObject({ ok: true, agentId: "ag_b", name: "老砚", updatedAt: "2026-12-02T03:30:00.000Z" });
    if (!peeked.ok) throw new Error(peeked.reason);
    expect(peeked.open.map((t) => t.threadId)).toEqual(["t_run"]);
    expect(peeked.open[0]).toMatchObject({ title: "事项 t_run", status: "running", brief: "简述 t_run" });
    expect(peeked.recentClosed).toEqual([expect.objectContaining({
      threadId: "t_done", status: "completed", closedAt: "2026-12-02T02:00:00.000Z",
      result: { outcome: "done", conclusion: "接口已上线，回归通过", at: "2026-12-02T02:00:00.000Z" },
    })]);
    expect(peeked.empty).toBeUndefined();
    expect(wakes).toEqual([]);
    expect(escalations).toEqual([]);
    expect(take).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(createChannel).not.toHaveBeenCalled();
    expect(putMeta).not.toHaveBeenCalled();
    for (const spy of [...inboxCalls, ...boardCalls]) expect(spy).not.toHaveBeenCalled();
    expect(await heads(ledger)).toEqual(before);
  });

  it("does not leave an activity row on the user timeline", async () => {
    const { ledger, repo, peer } = await harness();
    await repo.createThread("d_b", record("t_run", "running", "2026-12-02T03:30:00.000Z"));
    const visible = async () => Promise.all((await ledger.listChannels()).map(async (c) => (await ledger.read({ channelId: c.id })).events.filter((event) => isUserVisibleFlowEvent(event as Parameters<typeof isUserVisibleFlowEvent>[0]))));
    const before = await visible();
    expect((await peer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_b" } })).ok).toBe(true);
    expect(await visible()).toEqual(before);
    for (const channel of await ledger.listChannels()) {
      const events = (await ledger.read({ channelId: channel.id })).events;
      expect(events.some((e) => JSON.stringify(e).includes("peer.peek"))).toBe(false);
    }
  });

  it("does not return transcript text, notes, or promises", async () => {
    const { repo, peer } = await harness();
    await repo.createThread("d_b", record("t_run", "running", "2026-12-02T03:30:00.000Z"));
    const text = JSON.stringify(await peer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_b" } }));
    expect(text).toContain("t_run");
    expect(text).not.toContain("会话原文");
    expect(text).not.toContain(SECRET_NOTE);
    expect(text).not.toContain(SECRET_PROMISE);
    expect(text).not.toContain(PEER_ORIGINAL);
    expect(text).not.toContain("s_t_run");
  });

  it("returns a reason, not a silent empty, when the caller has no permission", async () => {
    const { peer } = await harness();
    expect(await peer.peek({ from: "ag_a", role: "executor", to: { agentId: "ag_b" } })).toMatchObject({ ok: false, reason: expect.stringContaining("执行会话") });
    expect(await peer.peek({ from: "ag_a", role: "member", to: { capability: "后端" } as never })).toMatchObject({ ok: false, reason: expect.stringContaining("agentId") });
    expect(await peer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_missing" } })).toMatchObject({ ok: false, reason: expect.stringContaining("ag_missing") });
    expect(await peer.peek({ from: "ag_stranger", role: "member", to: { agentId: "ag_b" } })).toMatchObject({ ok: false, reason: expect.stringContaining("成员目录") });
    expect(await peer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_a" } })).toMatchObject({ ok: false, reason: expect.any(String) });
  });

  it("explains an empty result and narrows to threadId", async () => {
    const { repo, peer } = await harness();
    expect(await peer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_b" } })).toMatchObject({ ok: true, open: [], recentClosed: [], empty: expect.stringContaining("老砚") });
    await repo.createThread("d_b", record("t_run", "running", "2026-12-02T03:30:00.000Z"));
    await repo.createThread("d_b", record("t_two", "waiting", "2026-12-02T03:31:00.000Z"));
    const one = await peer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_b" }, threadId: "t_run" });
    expect(one.ok && one.open.map((t) => t.threadId)).toEqual(["t_run"]);
    expect(await peer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_b" }, threadId: "t_none" })).toMatchObject({ ok: true, empty: expect.stringContaining("t_none") });
  });

  it("caps each list at 5, newest first, and the whole answer at 2400 characters", async () => {
    const { repo, peer } = await harness();
    for (let i = 0; i < 8; i += 1) {
      const at = `2026-12-02T03:${String(10 + i).padStart(2, "0")}:00.000Z`;
      await repo.createThread("d_b", record(`o${i}`, "running", at, { title: "长".repeat(300), brief: "述".repeat(600) }));
      await repo.createThread("d_b", record(`c${i}`, "completed", at, { closedAt: at, title: "长".repeat(300), brief: "述".repeat(600) }));
    }
    const peeked = await peer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_b" } });
    if (!peeked.ok) throw new Error(peeked.reason);
    expect(JSON.stringify(peeked).length).toBeLessThanOrEqual(FLOW_PEER_PEEK_MAX_CHARS);
    expect(peeked.open.length).toBeLessThanOrEqual(5);
    expect(peeked.recentClosed.length).toBeLessThanOrEqual(5);
    expect(peeked.open[0]?.threadId).toBe("o7");
    expect(peeked.truncated).toBe(true);
    expect(peeked.updatedAt).toBe("2026-12-02T03:17:00.000Z");

    const { repo: small, peer: smallPeer } = await harness();
    for (let i = 0; i < 7; i += 1) await small.createThread("d_b", record(`s${i}`, "running", `2026-12-02T03:0${i}:00.000Z`));
    const capped = await smallPeer.peek({ from: "ag_a", role: "member", to: { agentId: "ag_b" } });
    expect(capped.ok && capped.open.map((t) => t.threadId)).toEqual(["s6", "s5", "s4", "s3", "s2"]);
  });
});

describe("peer.peek routing", () => {
  it("is registered as an agent tool, placed as an authority tool and dispatched by the member agent", () => {
    expect(FLOW_PEER_PEEK_STATUS).toBe("service");
    expect(FLOW_AGENT_TOOL_IDS).toContain("peer.peek");
    expect(TOOL_PLACEMENTS["peer.peek"]).toEqual(TOOL_PLACEMENTS["peer.ask"]);
    expect(READ_ONLY_AUTHORITY_TOOL_IDS.has("peer.peek")).toBe(true);
    const memberAgent = readFileSync(new URL("../member-agent-service.ts", import.meta.url), "utf8");
    expect(memberAgent).toContain('case "peer.peek"');
  });

  it("is a read tool and does not carry the ask or tell fields", () => {
    const tool = flowAgentTools.find((entry) => entry.id === "peer.peek")!;
    expect(tool.mutability).toBe("read");
    expect(Object.keys((tool.inputSchema as unknown as { shape: Record<string, unknown> }).shape).sort()).toEqual(["threadId", "to"]);
  });
});
