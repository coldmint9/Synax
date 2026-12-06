import { describe, expect, it } from "vitest";
import { isUserVisibleFlowEvent, type FlowChannelKind, type FlowEvent, type FlowMember } from "../../../../../packages/contracts/flow.js";
import { FlowDeliveryAdapter } from "../delivery-adapter.js";
import { FlowSignalBus } from "../flow-signals.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowMemberBoardRepository } from "../member-board-repository.js";
import { FlowMemberInboxService } from "../member-inbox-service.js";
import { FlowMemberVoiceBudget } from "../member-voice.js";
import { FlowPeerMessageService } from "../peer-message-service.js";
import { FlowThreadRepository } from "../thread-repository.js";
import { FlowThreadResultRepository } from "../thread-result-repository.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

const A: FlowMember = { agentId: "ag_a", name: "阿澈", role: "前端", hue: 10, joinedSeq: 1 };
const B: FlowMember = { agentId: "ag_b", name: "老砚", role: "后端", hue: 200, joinedSeq: 1 };


function peerEnvelope(event: FlowEvent | undefined): Extract<FlowEvent, { type: "message.posted" }>["payload"]["peer"] {
  return event?.type === "message.posted" ? event.payload.peer : undefined;
}

async function harness() {
  const ledger = new MemoryFlowLedger();
  const repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
  const boards = new FlowMemberBoardRepository(repo, new FlowThreadResultRepository(repo));
  const inbox = new FlowMemberInboxService({ repo, delivery: new FlowDeliveryAdapter(new FakeFlowRuntime()) });
  const wakes: Array<{ channelId: string; agentIds: string[] }> = [];
  const escalations: string[] = [];
  const peer = new FlowPeerMessageService({
    repo,
    boards,
    inbox,
    budget: new FlowMemberVoiceBudget(),
    membersWithCapability: async () => [],
    threadDigest: async () => null,
    escalate: async (_channelId, input) => {
      escalations.push(input.reason);
    },
    wake: (channelId, agentIds) => {
      wakes.push({ channelId, agentIds });
    },
    now: () => "2026-12-01T12:00:00.000Z",
  });
  await ledger.createChannel({
    channel: { id: "d_a", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 1 },
    members: [A],
  });
  await ledger.createChannel({
    channel: { id: "d_b", projectId: "p1", kind: "direct", name: "老砚", memberCap: 1 },
    members: [B],
  });
  return { ledger, boards, inbox, peer, wakes, escalations };
}

describe("FlowPeerMessageService containers", () => {
  it("creates a hidden container, writes peer on it, and wakes the target on their direct", async () => {
    const { ledger, boards, inbox, peer, wakes } = await harness();
    const asked = await peer.ask({
      channelId: "d_a",
      from: "ag_a",
      to: { agentId: "ag_b" },
      question: "按钮对齐了吗",
      hop: 0,
    });
    expect(asked.to).toBe("ag_b");
    const channels = await ledger.listChannels();
    const containers = channels.filter((channel) => channel.kind === "container");
    expect(containers).toHaveLength(1);
    expect(containers[0]?.name).toBe("协作容器");
    const containerId = containers[0]!.id;
    expect(containerId).toMatch(/^flw_ct_/);
    const page = await ledger.read({ channelId: containerId });
    expect(page.events).toHaveLength(1);
    expect(peerEnvelope(page.events[0])).toMatchObject({ kind: "request", to: "ag_b" });
    expect(isUserVisibleFlowEvent(page.events[0]!)).toBe(false);
    expect((await boards.get(containerId, "ag_b")).incoming).toHaveLength(1);
    expect((await boards.get("d_b", "ag_b")).incoming).toHaveLength(1);
    expect((await inbox.get("d_b", "ag_b")).entries.some((entry) => entry.kind === "peer_request")).toBe(true);
    expect(wakes).toEqual([{ channelId: "d_b", agentIds: ["ag_b"] }]);
    const reused = await peer.ensureContainer("ag_a", "ag_b", "d_a");
    expect(reused).toBe(containerId);
  });

  it("returns a cross-chat reply and supports a notice in the reverse direction in the selected workspace", async () => {
    const { peer, inbox, boards } = await harness();
    const asked = await peer.ask({ channelId: "d_a", from: A.agentId, to: { agentId: B.agentId }, question: "核对一下金额", hop: 0, projectId: "picked" });
    await peer.reply({ channelId: "d_b", from: B.agentId, correlationId: asked.correlationId, text: "已核对", outcome: "answered" });
    await peer.tell({ channelId: "d_b", from: B.agentId, to: { agentId: A.agentId }, text: "附件也已核对", hop: 0, projectId: "picked" });
    expect((await boards.get("d_a", A.agentId)).outgoing.at(-1)?.state).toBe("answered");
    expect((await boards.get("d_b", B.agentId)).incoming.at(-1)?.state).toBe("answered");
    const mail = (await inbox.get("d_a", A.agentId)).entries;
    expect(mail).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "peer_reply", projectId: "picked", correlationId: asked.correlationId }),
      expect.objectContaining({ kind: "peer_inform", projectId: "picked", fromAgentId: B.agentId }),
    ]));
  });

  it("still writes and wakes when the target has no direct chat", async () => {
    const { ledger, peer, wakes } = await harness();
    await ledger.createChannel({
      channel: { id: "dir_c", projectId: "p1", kind: "container", name: "目录位", memberCap: 16 },
      members: [{ agentId: "ag_c", name: "小白", role: "设计", hue: 40, joinedSeq: 1 }],
    });
    const asked = await peer.ask({
      channelId: "d_a",
      from: "ag_a",
      to: { agentId: "ag_c" },
      question: "稿齐了吗",
      hop: 0,
    });
    expect(asked.to).toBe("ag_c");
    const containerId = (await ledger.listChannels()).find((channel) => channel.id.startsWith("flw_ct_"))?.id;
    expect(containerId).toBeTruthy();
    const page = await ledger.read({ channelId: containerId! });
    expect(peerEnvelope(page.events[0])).toBeTruthy();
    expect(wakes.at(-1)).toEqual({ channelId: containerId, agentIds: ["ag_c"] });
  });
});

describe("FlowPeerMessageService container kind", () => {
  it("reuses a stored group container that already holds both members and writes nothing new as group", async () => {
    const { ledger, peer } = await harness();
    await ledger.createChannel({
      
      channel: { id: "legacy_g", projectId: "p1", kind: "group" as unknown as FlowChannelKind, name: "存量群", memberCap: 4 },
      members: [A, B],
    });
    const reused = await peer.ensureContainer("ag_a", "ag_b", "d_a");
    expect(reused).toBe("legacy_g");
    expect((await ledger.getChannel("legacy_g")).kind).toBe("group");
    await peer.ask({ channelId: "d_a", from: "ag_a", to: { agentId: "ag_b" }, question: "稿齐了吗", hop: 0 });
    const page = await ledger.read({ channelId: "legacy_g" });
    expect(peerEnvelope(page.events.at(-1))).toMatchObject({ kind: "request", to: "ag_b" });
    expect((await ledger.listChannels()).filter((channel) => channel.id.startsWith("flw_ct_"))).toHaveLength(0);
  });

  it("creates a new internal container with kind container", async () => {
    const { ledger, peer } = await harness();
    const id = await peer.ensureContainer("ag_a", "ag_b", "d_a");
    expect((await ledger.getChannel(id)).kind).toBe("container");
    expect((await ledger.listChannels()).some((channel) => channel.kind === "group")).toBe(false);
    expect(await peer.ensureContainer("ag_a", "ag_b", "d_a")).toBe(id);
  });
});

describe("peer expire user-side wake", () => {
  it("expires on the container ledger but wakes the asker on their direct, never the container", async () => {
    const { ledger, peer, wakes, inbox } = await harness();
    const asked = await peer.ask({
      channelId: "d_a",
      from: "ag_a",
      to: { agentId: "ag_b" },
      question: "按钮对齐了吗",
      hop: 0,
    });
    const containerId = (await ledger.listChannels()).find((channel) => channel.id.startsWith("flw_ct_"))!.id;
    wakes.length = 0;
    await peer.expire(containerId, Date.parse("2099-01-01T00:00:00.000Z"));
    expect(wakes).toEqual([{ channelId: "d_a", agentIds: ["ag_a"] }]);
    expect(wakes.some((item) => item.channelId === containerId)).toBe(false);
    expect((await inbox.get("d_a", "ag_a")).entries.some((entry) => entry.kind === "timer")).toBe(true);
    expect(asked.to).toBe("ag_b");
  });

  it("creates the asker's direct rather than leaving the user-side expire wake on the container", async () => {
    const { ledger, peer, wakes, inbox } = await harness();
    await ledger.createChannel({
      channel: { id: "solo_c", projectId: "p1", kind: "container", name: "目录位", memberCap: 16 },
      members: [{ agentId: "ag_c", name: "小白", role: "设计", hue: 40, joinedSeq: 1 }],
    });
    await peer.ask({
      channelId: "solo_c",
      from: "ag_c",
      to: { agentId: "ag_b" },
      question: "稿齐了吗",
      hop: 0,
    });
    const containerId = (await ledger.listChannels()).find((channel) => channel.id.startsWith("flw_ct_"))!.id;
    wakes.length = 0;
    await peer.expire(containerId, Date.parse("2099-01-01T00:00:00.000Z"));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.channelId).not.toBe(containerId);
    expect(wakes[0]?.channelId).toMatch(/^flw_dm_/);
    expect(wakes[0]?.agentIds).toEqual(["ag_c"]);
    const created = await ledger.getChannel(wakes[0]!.channelId);
    expect(created.kind).toBe("direct");
    expect((await inbox.get(created.id, "ag_c")).entries.some((entry) => entry.kind === "timer")).toBe(true);
  });
});
