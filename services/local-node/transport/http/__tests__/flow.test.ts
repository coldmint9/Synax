import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FLOW_BUILTIN_MEMBER_AGENT_ID,
  flowMemberMode,
  type FlowCardActionRequest,
  type FlowCardActionResponse,
  type FlowLiveEvent,
  type FlowThread,
  type FlowThreadDetail,
} from "../../../../../packages/contracts/flow.js";
import { FlowChannelService, flowCardMetaKey, flowThreadMetaKey } from "../../../modules/flow/channel-service.js";
import type { FlowOrchestrator } from "../../../modules/flow/flow-ports.js";
import { FLOW_BUILTIN_MEMBER_CONFIG } from "../../../modules/flow/member-builtin-service.js";
import { FlowMemberDirectoryService } from "../../../modules/flow/member-directory-service.js";
import { FlowSignalBus } from "../../../modules/flow/flow-signals.js";
import { MemoryFlowLedger } from "../../../modules/flow/memory-ledger.js";
import { createFlowRoutes, type FlowStreamOptions } from "../flow.js";

let ledger: MemoryFlowLedger;
let signals: FlowSignalBus;
let service: FlowChannelService;
let orchestrator: FlowOrchestrator | null;
let app: ReturnType<typeof createFlowRoutes>;
const streams: Array<() => void> = [];

function build(stream: Partial<FlowStreamOptions> = {}) {
  app = createFlowRoutes({ service: () => service, signals: () => signals, orchestrator: () => orchestrator, stream });
}

beforeEach(async () => {
  ledger = new MemoryFlowLedger();
  signals = new FlowSignalBus();
  service = new FlowChannelService({ ledger, signals });
  orchestrator = null;
  build();
  
  
  await ledger.createChannel({ channel: { id: "ch", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 1 }, members: [] });
  await ledger.createChannel({ channel: { id: "other", projectId: "p2", kind: "container", name: "别人的协作容器", memberCap: 4 }, members: [] });
});
afterEach(() => { for (const stop of streams.splice(0)) stop(); });

const json = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function post(n: number, channelId = "ch") {
  for (let i = 1; i <= n; i++) await service.postMessage(channelId, { clientMessageId: `c${i}`, text: `m${i}` });
}

interface Frame { event: string; data: string; id?: string }

function openStream(path: string, headers: Record<string, string> = {}) {
  const controller = new AbortController();
  const ready = app.request(`http://localhost${path}`, { headers, signal: controller.signal });
  let buffer = "";
  const decoder = new TextDecoder();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const stop = () => { controller.abort(); void reader?.cancel().catch(() => {}); };
  streams.push(stop);
  const next = async (timeoutMs = 2000): Promise<Frame | null> => {
    if (!reader) {
      const response = await ready;
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      reader = response.body!.getReader();
    }
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const boundary = buffer.indexOf("\n\n");
      if (boundary !== -1) {
        const head = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const field = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(head)?.[1];
        return { event: field("event") ?? "message", data: field("data") ?? "", id: field("id") };
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("stream stalled");
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("stream stalled")), left)),
      ]);
      if (chunk.done) return null;
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };
  return { next, stop, response: ready };
}

describe("validation and errors", () => {
  it("rejects unknown fields with a FlowErrorBody", async () => {
    const res = await json("POST", "/channels/ch/messages", { clientMessageId: "c1", text: "hi", workDir: "/etc" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION" });
    const create = await json("POST", "/channels", { kind: "container", name: "x", projectId: "p1", permissions: "all" });
    expect(create.status).toBe(400);
    const card = await json("POST", "/channels/ch/cards/k/actions", { action: "allow", expectedRevision: 1, actionId: "a", model: "x" });
    expect(card.status).toBe(400);
    const bad = await app.request("http://localhost/channels/ch/read", { method: "POST", body: "not json" });
    expect(await bad.json()).toEqual({ error: "Request body must be JSON.", code: "VALIDATION" });
  });

  it("answers NOT_FOUND for an unknown channel", async () => {
    const res = await app.request("http://localhost/channels/nope/snapshot");
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("hidden collaboration containers", () => {
  it("refuses a user message in a container with a VALIDATION body", async () => {
    
    const res = await json("POST", "/channels/other/messages", { clientMessageId: "c1", text: "我来插一句" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION" });
    expect((await ledger.read({ channelId: "other" })).events).toEqual([]);
  });

  it("keeps the container out of the list, the snapshot and the paged history", async () => {
    await ledger.append("other", [
      { type: "message.posted", actor: { kind: "agent", agentId: "a1" }, payload: { messageId: "x1", text: "内部讨论" } },
    ]);
    const list = await (await json("GET", "/channels")).json() as { channels: Array<{ channelId: string }> };
    expect(list.channels.map((channel) => channel.channelId)).toEqual(["ch"]);
    expect(await (await json("GET", "/channels/other/snapshot")).json()).toMatchObject({ events: [], threads: [] });
    expect(await (await json("GET", "/channels/other/events")).json()).toMatchObject({ events: [] });
  });
});

describe("message attachments", () => {
  const file = {
    assetId: `asset_${"a".repeat(32)}`,
    name: "方案.pdf",
    mediaType: "application/pdf",
    size: 2048,
  };

  it("stores the files on the message and accepts a file-only send", async () => {
    const res = await json("POST", "/channels/ch/messages", { clientMessageId: "c1", text: "", attachments: [file] });
    expect(res.status).toBe(201);
    const page = await ledger.read({ channelId: "ch", limit: 10 });
    const posted = page.events.find((event) => event.type === "message.posted");
    expect(posted?.payload).toMatchObject({ text: "", attachments: [file] });
  });

  it("still needs words or a file", async () => {
    const res = await json("POST", "/channels/ch/messages", { clientMessageId: "c1", text: "  " });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION" });
  });

  it("rejects more files than one message may carry", async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ ...file, assetId: `asset_${String(i).padStart(32, "0")}` }));
    const res = await json("POST", "/channels/ch/messages", { clientMessageId: "c2", text: "看", attachments: many });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION" });
  });

  it("rejects an attachment id the runtime would not accept", async () => {
    const res = await json("POST", "/channels/ch/messages", {
      clientMessageId: "c3",
      text: "看",
      attachments: [{ ...file, assetId: "not-an-asset" }],
    });
    expect(res.status).toBe(400);
  });
});

describe("messages", () => {
  it("is idempotent on clientMessageId and answers 409 for a changed retry", async () => {
    const first = await json("POST", "/channels/ch/messages", { clientMessageId: "c1", text: "你好" });
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ seq: 1, messageId: "m_c1", duplicate: false });
    const again = await json("POST", "/channels/ch/messages", { clientMessageId: "c1", text: "你好" });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ seq: 1, messageId: "m_c1", duplicate: true });
    const conflict = await json("POST", "/channels/ch/messages", { clientMessageId: "c1", text: "不一样" });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });
});

describe("channel kind at the entry", () => {
  it("accepts the new container spelling and stores container", async () => {
    const res = await json("POST", "/channels", { kind: "container", name: "新容器", projectId: "p1" });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string; kind: string };
    expect(created.kind).toBe("container");
    expect((await ledger.getChannel(created.id)).kind).toBe("container");
  });

  it("still accepts the stock group spelling and normalizes it to container", async () => {
    
    const res = await json("POST", "/channels", { kind: "group", name: "旧写法", projectId: "p1" });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string; kind: string };
    expect(created.kind).toBe("container");
    expect((await ledger.getChannel(created.id)).kind).toBe("container");
  });
});

describe("shared channels", () => {
  it("serves the same single chat to every workspace", async () => {
    
    
    const dm = await service.createChannel({
      projectId: "p2",
      kind: "direct",
      name: "阿澈",
      members: [{ agentId: "a9", name: "阿澈", role: "前端", hue: 1 }],
    });
    expect((await app.request(`http://localhost/channels/${dm.id}/snapshot?projectId=p1`)).status).toBe(200);
    const send = await json("POST", `/channels/${dm.id}/messages?projectId=p1`, { clientMessageId: "c1", text: "x" });
    expect(send.status).toBe(201);
    expect((await ledger.read({ channelId: dm.id })).events).toHaveLength(1);
  });

  it("lists the single chats and hides the containers from the user", async () => {
    const created = await json("POST", "/channels", {
      kind: "direct",
      name: "单聊",
      projectId: "p1",
      members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 1 }],
    });
    expect(created.status).toBe(201);
    const list = await (await app.request("http://localhost/channels")).json() as { channels: Array<{ channelId: string; projectId: string }> };
    expect(list.channels.map((c) => c.projectId).sort()).toEqual(["p1", "p1"]);
    expect(list.channels.some((c) => c.channelId === "other")).toBe(false);
  });

  it("controls a thread whose channel belongs to another workspace", async () => {
    
    orchestrator = fakeOrchestrator("other");
    const res = await json("POST", "/threads/t1/control?projectId=p1", { control: "pause", actionId: "a1" });
    expect(res.status).toBe(200);
    expect(controlled).toBe(1);
  });
});

describe("member directory", () => {
  it("merges independent member edits across channels and clears only selected optional fields", async () => {
    const created = await json("POST", "/members", { projectId: "p1", config: { name: "甲", role: "测试", hue: 20 } });
    const { member, channel } = await created.json() as { member: { agentId: string }; channel: { id: string } };
    const route = `/members/${member.agentId}`;
    const group = await service.createChannel({ kind: "container", projectId: "p1", name: "协作" });
    await json("POST", `/channels/${group.id}/members`, { agentId: member.agentId });
    const capabilities = [{ id: "proofread", description: "校对" }];
    const edits = await Promise.all([
      json("PATCH", route, { role: "编辑", capabilities, skillIds: ["copy-review"] }),
      json("PATCH", route, { name: "乙" }),
    ]);
    expect(edits.map(response => response.status)).toEqual([200, 200]);
    for (const id of [group.id, channel.id]) {
      expect(await service.members(id)).toMatchObject([{ role: "编辑", name: "乙", capabilities, skillIds: ["copy-review"] }]);
    }
    expect((await json("PATCH", route, { clear: ["name"] })).status).toBe(400);
    expect((await json("PATCH", route, { builtin: true })).status).toBe(400);
    const cleared = await json("PATCH", route, { clear: ["capabilities"] });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).not.toHaveProperty("capabilities");
    expect(await service.members(group.id)).toMatchObject([{ name: "乙", skillIds: ["copy-review"] }]);
  });

  it("creates, joins, edits and deletes one employee across channels", async () => {
    const created = await json("POST", "/members", { config: { name: "阿澈", role: "前端", hue: 262 }, projectId: "p1" });
    expect(created.status).toBe(201);
    const { member, channel } = (await created.json()) as { member: { agentId: string }; channel: { id: string; kind: string } };
    expect(channel.kind).toBe("direct");

    
    const box = await service.createChannel({ projectId: "p1", kind: "container", name: "协作容器" });
    expect((await json("POST", `/channels/${box.id}/members`, { agentId: member.agentId })).status).toBe(200);
    expect((await json("POST", `/channels/${box.id}/members`, { agentId: member.agentId, name: "x" })).status).toBe(400);

    const edited = await json("PUT", `/members/${member.agentId}`, { name: "阿澈", role: "前端", hue: 262, permissionTier: "auto" });
    expect(edited.status).toBe(200);
    expect((await service.members(box.id))[0]?.permissionTier).toBe("auto");
    expect((await service.members(channel.id))[0]?.permissionTier).toBe("auto");

    const listed = (await (await json("GET", "/members")).json()) as { members: Array<{ directChannelId?: string; channels: unknown[] }> };
    expect(listed.members).toHaveLength(1);
    expect(listed.members[0]).toMatchObject({ directChannelId: channel.id });
    expect(listed.members[0]!.channels).toHaveLength(2);

    const direct = (await (await json("POST", `/members/${member.agentId}/direct`, { projectId: "p1" })).json()) as { id: string };
    expect(direct.id).toBe(channel.id);
    expect((await json("DELETE", `/members/${member.agentId}`)).status).toBe(200);
    expect(await service.members(box.id)).toEqual([]);
    expect(((await (await json("GET", "/members")).json()) as { members: unknown[] }).members).toEqual([]);
  });

  it("creates a member before any workspace exists", async () => {
    
    const created = await json("POST", "/members", { config: { name: "yun", role: "", hue: 210 } });
    expect(created.status).toBe(201);
    const { member, channel } = (await created.json()) as {
      member: { name: string; agentId: string };
      channel: { id: string; projectId: string; kind: string };
    };
    expect(member.name).toBe("yun");
    expect(channel).toMatchObject({ kind: "direct", projectId: "" });
    expect(await service.members(channel.id)).toMatchObject([{ agentId: member.agentId, name: "yun" }]);
  });

  it("accepts a member with an empty intro", async () => {
    const created = await json("POST", "/members", { config: { name: "小白", role: "", hue: 210 }, projectId: "p1" });
    expect(created.status).toBe(201);
    const { member } = (await created.json()) as { member: { name: string; role: string } };
    expect(member).toMatchObject({ name: "小白", role: "" });
  });

  it("accepts an avatar shape when creating a member conversation", async () => {
    const created = await json("POST", "/members", {
      config: { name: "超哥", role: "产品", hue: 168, shape: "cloud" },
      projectId: "p1",
    });
    expect(created.status).toBe(201);
    const { member } = (await created.json()) as { member: { name: string; shape?: string } };
    expect(member).toMatchObject({ name: "超哥", shape: "cloud" });

    const rejected = await json("POST", "/members", {
      config: { name: "超哥", role: "产品", hue: 168, shape: "star" },
      projectId: "p1",
    });
    expect(rejected.status).toBe(400);
  });

  it("saves the workflow mode picked in member settings", async () => {
    
    const created = await json("POST", "/members", {
      config: { name: "阿澈", role: "前端", hue: 262, mode: "goal" },
      projectId: "p1",
    });
    expect(created.status).toBe(201);
    const { member } = (await created.json()) as { member: { agentId: string; mode?: string } };
    expect(member.mode).toBe("goal");
    const box = await service.createChannel({ projectId: "p1", kind: "container", name: "协作容器" });
    expect((await json("POST", `/channels/${box.id}/members`, { agentId: member.agentId })).status).toBe(200);

    const edited = await json("PUT", `/members/${member.agentId}`, { name: "阿澈", role: "前端", hue: 262, mode: "super" });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ mode: "super" });
    
    expect((await service.members(box.id))[0]?.mode).toBe("super");
    const listed = (await (await json("GET", `/channels/${box.id}/members`)).json()) as { members: Array<{ mode?: string }> };
    expect(listed.members[0]?.mode).toBe("super");
    
    const directory = (await (await json("GET", "/members")).json()) as {
      members: Array<{ member: { agentId: string; mode?: string } }>;
    };
    expect(directory.members.find((entry) => entry.member.agentId === member.agentId)?.member.mode).toBe("super");
  });

  it("keeps the workflow mode saved from a channel member edit", async () => {
    
    const created = await json("POST", "/members", { config: { name: "阿澈", role: "前端", hue: 262 }, projectId: "p1" });
    expect(created.status).toBe(201);
    const { member } = (await created.json()) as { member: { agentId: string } };
    const box = await service.createChannel({ projectId: "p1", kind: "container", name: "协作容器" });
    expect((await json("POST", `/channels/${box.id}/members`, { agentId: member.agentId })).status).toBe(200);
    const edited = await json("PUT", `/channels/${box.id}/members/${member.agentId}`, {
      name: "阿澈",
      role: "前端",
      hue: 262,
      mode: "goal",
    });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ mode: "goal" });
    expect((await service.members(box.id))[0]?.mode).toBe("goal");
    const listed = (await (await json("GET", `/channels/${box.id}/members`)).json()) as { members: Array<{ mode?: string }> };
    expect(listed.members[0]?.mode).toBe("goal");
  });

  it("edits the built-in member's workflow mode and keeps it built-in", async () => {
    
    const direct = await service.createChannel({
      kind: "direct",
      name: "Flow 助手",
      projectId: "p1",
      memberCap: 1,
      members: [{ agentId: FLOW_BUILTIN_MEMBER_AGENT_ID, ...FLOW_BUILTIN_MEMBER_CONFIG }],
    });
    const edited = await json("PUT", `/members/${FLOW_BUILTIN_MEMBER_AGENT_ID}`, {
      name: "Flow 助手",
      role: "统筹",
      hue: 205,
      shape: "cloud",
      permissionTier: "unrestricted",
      mode: "super",
    });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ mode: "super", builtin: true });
    const listed = (await (await json("GET", `/channels/${direct.id}/members`)).json()) as {
      members: Array<{ agentId: string; mode?: string; builtin?: boolean }>;
    };
    expect(listed.members.find((entry) => entry.agentId === FLOW_BUILTIN_MEMBER_AGENT_ID)).toMatchObject({
      mode: "super",
      builtin: true,
    });
  });

  it("rejects a workflow mode the runtime cannot run", async () => {
    const created = await json("POST", "/members", { config: { name: "阿澈", role: "前端", hue: 262 }, projectId: "p1" });
    const { member } = (await created.json()) as { member: { agentId: string } };
    const rejected = await json("PUT", `/members/${member.agentId}`, { name: "阿澈", role: "前端", hue: 262, mode: "turbo" });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: "VALIDATION" });
  });

  it("keeps an edit without a mode working and reads it back as auto", async () => {
    
    const created = await json("POST", "/members", { config: { name: "阿澈", role: "前端", hue: 262 }, projectId: "p1" });
    const { member } = (await created.json()) as { member: { agentId: string } };
    const legacy = await json("PUT", `/members/${member.agentId}`, { name: "阿澈", role: "前端", hue: 262 });
    expect(legacy.status).toBe(200);
    expect(flowMemberMode((await legacy.json()) as { mode?: "auto" | "goal" | "super" })).toBe("auto");
  });
});

let controlled = 0;
let lastAction: FlowCardActionRequest | undefined;
let discarded: string[] = [];
function fakeOrchestrator(channelId: string, liveValues: FlowLiveEvent[] = []): FlowOrchestrator {
  controlled = 0;
  lastAction = undefined;
  discarded = [];
  const detail: FlowThreadDetail = {
    thread: { id: "t1", channelId, projectId: "p1", ownerAgentId: "a", rootSessionId: "s", title: "t", brief: "", status: "running", revision: 1, createdAt: "", updatedAt: "" },
    activity: [],
  };
  return {
    start: async () => {}, stop: async () => {},
    handleCardAction: async (_ch, cardId, request): Promise<FlowCardActionResponse> => {
      lastAction = request;
      return { card: { cardId, kind: "progress", revision: 2, state: "resolved", data: { title: "x" } }, duplicate: false };
    },
    controlThread: async () => { controlled++; return detail; },
    discardChannelWork: async (id) => { discarded.push(id); return 1; },
    threadDetail: async () => detail,
    liveValues: () => liveValues,
  };
}

describe("deleting a channel", () => {
  it("stops an in-flight item first when the deletion is forced", async () => {
    const box = await service.createChannel({ projectId: "p1", kind: "container", name: "协作容器" });
    await ledger.putMeta(box.id, flowThreadMetaKey("t1"), {
      id: "t1", channelId: box.id, ownerAgentId: "a1", rootSessionId: "s1", title: "在办的活", brief: "",
      status: "running", revision: 1, createdAt: "", updatedAt: "",
    }, 0);
    
    const refused = await json("DELETE", `/channels/${box.id}`);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toMatch(/1 件事项在办/);

    orchestrator = fakeOrchestrator(box.id);
    const forced = await json("DELETE", `/channels/${box.id}?force=1`);
    expect(forced.status).toBe(200);
    expect(await forced.json()).toEqual({ removed: box.id });
    
    expect(discarded).toEqual([box.id]);
    expect((await json("GET", `/channels/${box.id}/snapshot`)).status).toBe(404);
  });

  it("removes the channel with its history", async () => {
    const box = await service.createChannel({ projectId: "p1", kind: "container", name: "协作容器" });
    await ledger.append(box.id, [
      { type: "message.posted", actor: { kind: "agent", agentId: "a1" }, payload: { messageId: "x1", text: "内部讨论" } },
    ]);
    const removed = await json("DELETE", `/channels/${box.id}`);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ removed: box.id });

    expect((await json("GET", `/channels/${box.id}/snapshot`)).status).toBe(404);
    
    expect((await json("DELETE", `/channels/${box.id}`)).status).toBe(404);
  });

  it("deletes a hidden container but refuses a direct chat that still has its contact", async () => {
    
    expect((await json("DELETE", "/channels/other?projectId=p1")).status).toBe(200);

    await ledger.createChannel({
      channel: { id: "dm", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 1 },
      members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 1, joinedSeq: 0 }],
    });
    const refused = await json("DELETE", "/channels/dm");
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toMatch(/单聊/);
  });
});

describe("orchestrator-backed routes", () => {
  it("answer 503 UNAVAILABLE without an orchestrator", async () => {
    const card = await json("POST", "/channels/ch/cards/k/actions", { action: "allow", expectedRevision: 1, actionId: "a1" });
    expect(card.status).toBe(503);
    expect(await card.json()).toMatchObject({ code: "UNAVAILABLE" });
    const control = await json("POST", "/threads/t1/control", { control: "stop", actionId: "a1" });
    expect(control.status).toBe(503);
    expect((await app.request("http://localhost/threads/t1")).status).toBe(503);
  });

  it("route card actions for known cards and thread controls", async () => {
    orchestrator = fakeOrchestrator("ch");
    expect((await json("POST", "/channels/ch/cards/k/actions", { action: "allow", expectedRevision: 1, actionId: "a1" })).status).toBe(404);
    await ledger.putMeta("ch", flowCardMetaKey("k"), { cardId: "k", kind: "progress", revision: 1, state: "open", data: { title: "x" } }, 0);
    const card = await json("POST", "/channels/ch/cards/k/actions", { action: "allow", expectedRevision: 1, actionId: "a1" });
    expect(card.status).toBe(200);
    const pickWithoutOption = await json("POST", "/channels/ch/cards/k/actions", { action: "pick", expectedRevision: 1, actionId: "a2" });
    expect(pickWithoutOption.status).toBe(400);
    const answer = await json("POST", "/channels/ch/cards/k/actions", {
      action: "answer",
      answers: { history: "hard", scope: ["group"] },
      expectedRevision: 1,
      actionId: "a3",
    });
    expect(answer.status).toBe(200);
    expect(lastAction?.answers).toEqual({ history: "hard", scope: ["group"] });
    const answersOnPick = await json("POST", "/channels/ch/cards/k/actions", {
      action: "pick",
      option: 0,
      answers: { history: "hard" },
      expectedRevision: 1,
      actionId: "a4",
    });
    expect(answersOnPick.status).toBe(400);
    
    const skip = await json("POST", "/channels/ch/cards/k/actions", { action: "skip", expectedRevision: 1, actionId: "a5" });
    expect(skip.status).toBe(200);
    expect(lastAction).toMatchObject({ action: "skip" });
    expect(lastAction?.answers).toBeUndefined();
    
    const typed = await json("POST", "/channels/ch/cards/k/actions", {
      action: "answer",
      answers: { count: 3, confirmed: true },
      expectedRevision: 1,
      actionId: "a6",
    });
    expect(typed.status).toBe(200);
    expect(lastAction?.answers).toEqual({ count: 3, confirmed: true });
    const control = await json("POST", "/threads/t1/control?projectId=p1", { control: "pause", actionId: "a1" });
    expect(control.status).toBe(200);
    expect(controlled).toBe(1);
  });
});

describe("snapshot, history, read, patch", () => {
  it("serves snapshot and pages history backwards", async () => {
    await post(60);
    const snap = await (await app.request("http://localhost/channels/ch/snapshot?projectId=p1")).json() as { events: Array<{ seq: number }>; headSeq: number; live: unknown[] };
    expect(snap.headSeq).toBe(60);
    expect(snap.events).toHaveLength(50);
    expect(snap.live).toEqual([]);
    const page = await (await app.request("http://localhost/channels/ch/events?before=11&limit=5")).json() as { events: Array<{ seq: number }>; hasMore: boolean };
    expect(page.events.map((e) => e.seq)).toEqual([6, 7, 8, 9, 10]);
    expect(page.hasMore).toBe(true);
    const first = await (await app.request("http://localhost/channels/ch/events?before=3&limit=5")).json() as { events: Array<{ seq: number }>; hasMore: boolean };
    expect(first).toMatchObject({ hasMore: false });
    expect(first.events.map((e) => e.seq)).toEqual([1, 2]);
    expect((await app.request("http://localhost/channels/ch/events?limit=0")).status).toBe(400);
    expect((await app.request("http://localhost/channels/ch/events?before=-1")).status).toBe(400);
  });

  it("stores the read position and patches the channel", async () => {
    await post(3);
    expect(await (await json("POST", "/channels/ch/read", { seq: 2 })).json()).toEqual({ readSeq: 2 });
    const patched = await json("PATCH", "/channels/ch", { name: "新名字" });
    expect(await patched.json()).toMatchObject({ name: "新名字" });
    expect((await json("PATCH", "/channels/ch", {})).status).toBe(400);
  });
});

describe("channel stream", () => {
  it("replays seq > Last-Event-ID, then pushes live appends with id = seq", async () => {
    await post(5);
    const stream = openStream("/channels/ch/stream", { "last-event-id": "3" });
    const a = await stream.next();
    const b = await stream.next();
    expect([a, b].map((f) => [f!.event, f!.id])).toEqual([["flow.event", "4"], ["flow.event", "5"]]);
    await service.postMessage("ch", { clientMessageId: "c6", text: "m6" });
    const live = await stream.next();
    expect(live).toMatchObject({ event: "flow.event", id: "6" });
    expect(JSON.parse(live!.data)).toMatchObject({ seq: 6, type: "message.posted" });
  });

  it("uses the cursor query when there is no Last-Event-ID, and the header wins over it", async () => {
    await post(3);
    const viaQuery = openStream("/channels/ch/stream?cursor=2");
    expect((await viaQuery.next())!.id).toBe("3");
    const both = openStream("/channels/ch/stream?cursor=0", { "last-event-id": "2" });
    expect((await both.next())!.id).toBe("3");
  });

  it("starts at headSeq without a cursor and catches up through gaps by re-reading the ledger", async () => {
    await post(2);
    const stream = openStream("/channels/ch/stream");
    
    await ledger.append("ch", [{ type: "message.posted", actor: { kind: "system" }, payload: { messageId: "x", text: "silent" } }]);
    await service.postMessage("ch", { clientMessageId: "c9", text: "loud" });
    expect((await stream.next())!.id).toBe("3");
    expect((await stream.next())!.id).toBe("4");
  });

  it("resets and ends when the replay is larger than the backlog budget", async () => {
    build({ maxBacklog: 3 });
    await post(10);
    const stream = openStream("/channels/ch/stream?cursor=2");
    const frame = await stream.next();
    expect(frame!.event).toBe("flow.reset");
    expect(JSON.parse(frame!.data)).toMatchObject({ reason: "backlog", headSeq: 10 });
    expect(await stream.next()).toBeNull();
  });

  it("resets when the cursor is older than the ledger floor", async () => {
    await post(5);
    const read = ledger.read.bind(ledger);
    ledger.read = async (query) => {
      const page = await read(query);
      return { ...page, floorSeq: 4, events: page.events.filter((e) => e.seq >= 4) };
    };
    const stream = openStream("/channels/ch/stream?cursor=1");
    const frame = await stream.next();
    expect(frame!.event).toBe("flow.reset");
    expect(JSON.parse(frame!.data)).toMatchObject({ reason: "cursor_too_old" });
    expect(await stream.next()).toBeNull();
  });

  it("resets a caught-up tab after the history was cleared, so it reloads to empty", async () => {
    await post(3);
    
    await ledger.clearChannelHistory("ch");
    const stream = openStream("/channels/ch/stream?cursor=3");
    const frame = await stream.next();
    expect(frame!.event).toBe("flow.reset");
    expect(JSON.parse(frame!.data)).toMatchObject({ reason: "cursor_too_old", headSeq: 4 });
    expect(await stream.next()).toBeNull();
    
    await service.postMessage("ch", { clientMessageId: "after", text: "新的一句" });
    expect((await ledger.read({ channelId: "ch" })).events.map((event) => event.seq)).toEqual([5]);
  });

  it("resets a cursor ahead of headSeq", async () => {
    await post(2);
    const frame = await openStream("/channels/ch/stream?cursor=9").next();
    expect(JSON.parse(frame!.data)).toMatchObject({ reason: "cursor_ahead", headSeq: 2 });
  });

  it("coalesces live events by key and ignores other channels", async () => {
    await post(1);
    const stream = openStream("/channels/ch/stream", { "last-event-id": "0" });
    expect((await stream.next())!.id).toBe("1");
    signals.emitLive({ type: "live.card", channelId: "other", cardId: "k", percent: 1 });
    signals.emitLive({ type: "live.card", channelId: "ch", cardId: "k", percent: 10 });
    signals.emitLive({ type: "live.card", channelId: "ch", cardId: "k", percent: 20 });
    signals.emitLive({ type: "live.typing", channelId: "ch", agentId: "a1", typing: true });
    const frames = [await stream.next(), await stream.next()];
    const values = frames.map((f) => JSON.parse(f!.data));
    expect(frames.every((f) => f!.event === "flow.live" && f!.id === undefined)).toBe(true);
    expect(values.map((v) => v.channelId)).toEqual(["ch", "ch"]);
    expect(values.map((v) => v.type === "live.card" ? `card:${v.percent}` : v.type)).toEqual(
      values[0].percent === 10 ? ["card:10", "card:20"] : ["card:20", "live.typing"],
    );
  });

  it("resets a slow reader whose live buffer overflows", async () => {
    build({ bufferEvents: 2 });
    const stream = openStream("/channels/ch/stream");
    await stream.response;
    
    for (let i = 0; i < 50; i++) signals.emitLive({ type: "live.card", channelId: "ch", cardId: `k${i}`, percent: i });
    const frames: string[] = [];
    for (let frame = await stream.next(); frame; frame = await stream.next()) frames.push(frame.event);
    expect(frames.at(-1)).toBe("flow.reset");
  });

  it("pings on the configured interval", async () => {
    build({ pingMs: 20 });
    const stream = openStream("/channels/ch/stream");
    expect((await stream.next())!.event).toBe("ping");
  });
});

describe("summary stream", () => {
  it("sends every single chat's summary and coalesced updates", async () => {
    build({ summaryDelayMs: 10 });
    const buddy = await service.createChannel({
      projectId: "p2",
      kind: "direct",
      name: "阿澈",
      members: [{ agentId: "a2", name: "阿澈", role: "前端", hue: 2 }],
    });
    await post(1);
    const stream = openStream("/stream");
    const initial = await stream.next();
    expect(initial!.event).toBe("flow.summary");
    const second = await stream.next();
    
    expect([JSON.parse(initial!.data).channelId, JSON.parse(second!.data).channelId].sort()).toEqual(["ch", buddy.id].sort());
    await service.postMessage("ch", { clientMessageId: "c2", text: "m2" });
    await service.postMessage("ch", { clientMessageId: "c3", text: "m3" });
    let update = await stream.next();
    while (update && JSON.parse(update.data).channelId !== "ch") update = await stream.next();
    expect(JSON.parse(update!.data)).toMatchObject({ channelId: "ch", headSeq: 3, lastPreview: "m3", lastAuthor: "我" });
  });

  it("reports busy bots across hidden containers and keeps the indicator until all work ends", async () => {
    const work = { type: "live.work", channelId: "other", agentId: "a2", sessionId: "s2", status: "working" } as const;
    const thread: FlowThread = {
      id: "t2", channelId: "other", ownerAgentId: "a2", rootSessionId: "s3", projectId: "p2",
      title: "协作事项", brief: "", status: "running", revision: 1,
      createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z",
    };
    await ledger.putMeta("other", flowThreadMetaKey(thread.id), { view: thread }, 0);
    const stream = openStream("/stream");
    const next = async (name: string) => {
      for (let event = await stream.next(); event; event = await stream.next()) {
        if (event.event === name) return JSON.parse(event.data);
      }
      throw new Error(`Missing stream event: ${name}`);
    };

    expect(await next("flow.bot-work.snapshot")).toEqual(["a2"]);
    for (const stage of ["reading", "editing", "running", "replying"] as const) {
      signals.emitLive({ ...work, stage });
    }
    signals.emitAppend({
      channelId: "other",
      projectId: "p2",
      events: [{
        channelId: "other", seq: 1, at: thread.updatedAt, type: "thread.updated",
        actor: { kind: "system" }, payload: { thread: { ...thread, status: "completed", revision: 2 } },
      }],
    });
    const otherWork = { ...work, channelId: "ch", sessionId: "s4" };
    signals.emitLive(otherWork);
    signals.emitLive({ ...work, status: "idle" });
    signals.emitLive({ ...otherWork, status: "waiting" });
    expect(await next("flow.bot-work.changed")).toEqual({ agentId: "a2", busy: false });

    signals.emitLive({ ...work, stage: "searching" });
    expect(await next("flow.bot-work.changed")).toEqual({ agentId: "a2", busy: true });
  });

  it("notifies an already open directory after batch recruitment and subsequent role edits", async () => {
    build({ summaryDelayMs: 1 });
    const directory = new FlowMemberDirectoryService({ channels: () => service });
    const stream = openStream("/stream");
    expect((await stream.next())?.event).toBe("flow.summary");
    async function nextDirectoryChange() {
      for (let frame = await stream.next(); frame; frame = await stream.next()) {
        if (frame.event === "flow.directory.changed") return;
      }
      throw new Error("Directory stream ended");
    }
    const specs = [{ name: "小测", role: "执行测试" }, { name: "小验", role: "独立复核" }];
    const { members } = await directory.recruit("p1", { agentId: "pm", name: "经理", role: "管理", hue: 0, joinedSeq: 0 }, {
      batchId: "qa", members: specs,
    });
    await nextDirectoryChange();
    const entries = (await (await json("GET", "/members")).json()).members;
    for (const [i, contact] of members.entries()) {
      expect(entries).toContainEqual(expect.objectContaining({
        directChannelId: contact.directChannelId,
        member: expect.objectContaining({ agentId: contact.agentId, ...specs[i] }),
      }));
    }
    await directory.patch(members[0].agentId, { role: "回归测试" });
    await nextDirectoryChange();
    expect((await directory.list()).find(entry => entry.member.agentId === members[0].agentId)?.member.role).toBe("回归测试");
  });

  it("narrows to one default workspace when projectId is given", async () => {
    const stream = openStream("/stream?projectId=p1");
    const initial = await stream.next();
    expect(JSON.parse(initial!.data)).toMatchObject({ channelId: "ch", projectId: "p1" });
  });
});

describe("clearing a direct chat's history", () => {
  async function directChat() {
    return service.createChannel({
      projectId: "p1",
      kind: "direct",
      name: "阿澈",
      members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 10 }],
    });
  }

  it("answers the new head and floor and leaves the chat empty", async () => {
    orchestrator = fakeOrchestrator("ch");
    const chat = await directChat();
    await service.postMessage(chat.id, { clientMessageId: "c1", text: "清掉这句" });

    const res = await json("POST", `/channels/${chat.id}/clear-history`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ headSeq: 2, floorSeq: 3 });

    const snapshot = await json("GET", `/channels/${chat.id}/snapshot`);
    expect((await snapshot.json()).events).toEqual([]);
    const events = await json("GET", `/channels/${chat.id}/events`);
    expect((await events.json()).events).toEqual([]);
    
    const members = await json("GET", `/channels/${chat.id}/members`);
    expect((await members.json()).members).toHaveLength(1);
  });

  it("refuses an internal collaboration container and says why", async () => {
    const box = await service.createChannel({ projectId: "p1", kind: "container", name: "协作容器" });
    orchestrator = fakeOrchestrator(box.id);
    const res = await json("POST", `/channels/${box.id}/clear-history`);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/只有单聊/);
  });

  it("refuses while an item is still in flight", async () => {
    orchestrator = fakeOrchestrator("ch");
    const chat = await directChat();
    await ledger.putMeta(chat.id, flowThreadMetaKey("t1"), {
      id: "t1", channelId: chat.id, ownerAgentId: "a1", rootSessionId: "s1", title: "在办的活", brief: "",
      status: "running", revision: 1, createdAt: "", updatedAt: "",
    }, 0);

    const res = await json("POST", `/channels/${chat.id}/clear-history`);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/1 件事项在办/);
  });

  it("answers 503 without an orchestrator instead of clearing only the messages", async () => {
    orchestrator = null;
    const chat = await directChat();
    await service.postMessage(chat.id, { clientMessageId: "c1", text: "别只清一半" });

    const res = await json("POST", `/channels/${chat.id}/clear-history`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "UNAVAILABLE" });
    
    expect((await ledger.read({ channelId: chat.id })).events).toHaveLength(1);
  });
});

describe("peer communication in direct chats", () => {
  it("updates a contact's pool on assignment and removes a transferred item", async () => {
    const member = { agentId: "a", name: "阿澈", role: "", hue: 10, joinedSeq: 0 };
    await ledger.putMember("ch", member);
    await ledger.putMember("other", member);
    const stream = openStream("/channels/ch/stream");
    const snapshots = [await stream.next(), await stream.next()];
    expect(snapshots.map((frame) => frame?.event).sort()).toEqual(["flow.live", "flow.peer-history"]);
    expect(JSON.parse(snapshots.find((frame) => frame?.event === "flow.live")!.data))
      .toMatchObject({ type: "live.member-pool", channelId: "ch", threads: [] });

    const thread: FlowThread = {
      id: "assigned", channelId: "other", ownerAgentId: "a", rootSessionId: "session-a",
      projectId: "p2", title: "协作事项", brief: "", status: "running", revision: 1,
      createdAt: "2026-12-03T00:00:00Z", updatedAt: "2026-12-03T00:00:00Z",
    };
    const publish = async (view: FlowThread, type: "thread.created" | "thread.updated") => {
      const result = await ledger.append("other", [{
        type, actor: { kind: "system" }, payload: { thread: view },
        idempotencyKey: `pool:${view.revision}`,
      }]);
      signals.emitAppend({ channelId: "other", projectId: "p2", events: result.events });
      const frame = await stream.next();
      expect(frame?.event).toBe("flow.live");
      expect(frame?.id).toBeUndefined();
      return JSON.parse(frame!.data);
    };
    expect(await publish(thread, "thread.created")).toMatchObject({
      type: "live.pool-item", channelId: "ch", threadId: thread.id, thread,
    });
    expect(await publish({ ...thread, ownerAgentId: "b", revision: 2 }, "thread.updated")).toMatchObject({
      type: "live.pool-item", channelId: "ch", threadId: thread.id, thread: null,
    });
  });

  it("streams receipts before the Bot pool loads without advancing the direct cursor, and reads only the selected pair", async () => {
    for (const id of ["a", "b", "c"]) {
      const member = { agentId: id, name: id, role: "", hue: 10, joinedSeq: 0 };
      await ledger.putMember("other", member);
      if (id === "a") await ledger.putMember("ch", member);
    }
    const send = async (from: string, to: string, text: string) => {
      const result = await ledger.append("other", [{
        type: "message.posted", actor: { kind: "agent", agentId: from },
        idempotencyKey: `peer:${text}`,
        payload: { messageId: text, text, hop: 1, peer: { kind: "inform", correlationId: text, to } },
      }]);
      signals.emitAppend({ channelId: "other", projectId: "p2", events: result.events });
    };
    await send("a", "b", "先核对数量");
    await send("b", "c", "另一组的私聊");
    const readPool = service.memberPool.bind(service);
    let releasePool!: () => void;
    const pendingPool = new Promise<void>((resolve) => { releasePool = resolve; });
    vi.spyOn(service, "memberPool").mockImplementation(async (...args) => {
      await pendingPool;
      return readPool(...args);
    });
    const stream = openStream("/channels/ch/stream");
    try {
      const snapshot = await stream.next();
      expect(snapshot?.event).toBe("flow.peer-history");
      expect(snapshot?.id).toBeUndefined();
      expect(JSON.parse(snapshot!.data).rows).toEqual([expect.objectContaining({ from: "a", to: "b" })]);
      expect(snapshot!.data).not.toContain("先核对数量");
      await send("b", "a", "已核对");
      const receipt = await stream.next();
      expect(receipt?.event).toBe("flow.peer-receipt");
      expect(receipt?.id).toBeUndefined();
      expect(JSON.parse(receipt!.data)).toMatchObject({ from: "b", to: "a", channelId: "other" });
    } finally {
      releasePool();
    }
    const pool = await stream.next();
    expect(pool?.event).toBe("flow.live");
    expect(pool?.id).toBeUndefined();
    expect(JSON.parse(pool!.data)).toMatchObject({ type: "live.member-pool", channelId: "ch" });
    await send("a", "c", "检查交付日期");
    const response = await json("GET", "/channels/ch/peer-history?peer=b");
    expect(response.status).toBe(200);
    const detail = await response.json();
    expect(detail.rows.map((r: { text: string }) => r.text)).toEqual(["先核对数量", "已核对"]);
    expect((await json("GET", "/channels/other/peer-history?peer=b")).status).toBe(400);
  });
});
