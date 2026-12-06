




import { afterEach, describe, expect, it } from "vitest";
import type { FlowChannel, FlowEvent } from "../../../../../packages/contracts/flow.js";
import { flowLedger, flowRoutes, startFlowRuntime, stopFlowRuntime } from "../../../composition/flow.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import type { FlowRouterModel } from "../router-model-adapter.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

const PROJECT = "p_flow_it";


const unusedModel: FlowRouterModel = {
  async route() { throw new Error("router model should not be called"); },
  async probe() { throw new Error("router model should not be called"); },
};

const request = (method: string, path: string, body?: unknown) =>
  flowRoutes.request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function until<T>(probe: () => Promise<T | undefined | false>, timeoutMs = 3_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(async () => {
  await stopFlowRuntime();
});

describe("flow runtime composition", () => {
  it("routes a direct message to the member and delivers the work it opens once", async () => {
    const ledger = new MemoryFlowLedger();
    const runtime = new FakeFlowRuntime();
    const state = await startFlowRuntime({
      ledger,
      runtime,
      routerModel: unusedModel,
      listChannels: () => ledger.listChannels(),
      dispatcher: { batchQuietMs: 5, batchMaxWaitMs: 20 },
      reconcileIntervalMs: 60_000,
    });
    expect(state).toEqual({ running: true });
    expect(flowLedger()).toBe(ledger);
    
    expect(await startFlowRuntime({ ledger: new MemoryFlowLedger() })).toEqual({ running: true });
    expect(flowLedger()).toBe(ledger);

    const created = await request("POST", "/channels", {
      kind: "direct",
      name: "单聊",
      projectId: PROJECT,
      members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 0 }],
    });
    expect(created.status).toBe(201);
    const channel = (await created.json()) as FlowChannel;

    const sent = await request("POST", `/channels/${channel.id}/messages`, { clientMessageId: "c1", text: "把登录页改成深色" });
    expect(sent.status).toBe(201);
    const { messageId } = (await sent.json()) as { messageId: string };

    const events = await until(async () => {
      const all = (await ledger.read({ channelId: channel.id, after: 0, limit: 200 })).events as FlowEvent[];
      return all.some((e) => e.type === "route.decided") ? all : undefined;
    });

    const types = events.map((e) => e.type);
    const routed = types.indexOf("route.decided");
    expect(routed).toBeGreaterThan(types.indexOf("message.posted"));
    expect(types.filter((t) => t === "route.decided")).toHaveLength(1);

    const route = events[routed] as Extract<FlowEvent, { type: "route.decided" }>;
    expect(route.payload).toMatchObject({ messageIds: [messageId], action: "answer", agentId: "a1" });
    const member = await until(async () => runtime.submits.length === 1 ? runtime.only() : undefined);
    expect(runtime.submits[0]!.message).toContain("把登录页改成深色");

    const opened = await request("POST", "/agent-tools", {
      sessionId: member.id, runId: member.runs[0]!.runId, toolId: "thread.start",
      args: { title: "登录页配色", brief: "把登录页改成深色，并验证页面样式。" },
    });
    expect(opened.status).toBe(200);
    const { result: { threadId } } = (await opened.json()) as { result: { threadId: string } };
    const threadEvents = (await ledger.read({ channelId: channel.id, after: 0, limit: 200 })).events
      .filter((event) => event.type === "thread.created");
    expect(threadEvents).toHaveLength(1);
    const thread = threadEvents[0]!.payload.thread;
    expect(thread).toMatchObject({ id: threadId, ownerAgentId: "a1" });
    expect(runtime.submits).toHaveLength(2);
    expect(runtime.submits[1]).toMatchObject({ sessionId: thread.rootSessionId });
    expect(runtime.submits[1]!.message).toContain("验证页面样式");

    
    const detail = await request("GET", `/threads/${thread.id}`);
    expect(detail.status).toBe(200);

    
    await request("POST", `/channels/${channel.id}/messages`, { clientMessageId: "c1", text: "把登录页改成深色" });
    await new Promise((r) => setTimeout(r, 50));
    expect(runtime.submits).toHaveLength(2);
  });

  it("carries a message's files into the run as content parts", async () => {
    const ledger = new MemoryFlowLedger();
    const runtime = new FakeFlowRuntime();
    await startFlowRuntime({
      ledger,
      runtime,
      routerModel: unusedModel,
      listChannels: () => ledger.listChannels(),
      dispatcher: { batchQuietMs: 5, batchMaxWaitMs: 20 },
      reconcileIntervalMs: 60_000,
    });
    const created = await request("POST", "/channels", {
      kind: "direct",
      name: "单聊",
      projectId: PROJECT,
      members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 0 }],
    });
    const channel = (await created.json()) as FlowChannel;
    const assetId = `asset_${"a".repeat(32)}`;

    
    const sent = await request("POST", `/channels/${channel.id}/messages`, {
      clientMessageId: "c1",
      text: "",
      attachments: [{ assetId, name: "截图.png", mediaType: "image/png", size: 2048 }],
    });
    expect(sent.status).toBe(201);

    await until(async () => runtime.submits.length > 0);
    expect(runtime.submits[0]!.parts).toEqual([{ type: "image", assetId }]);
    expect(runtime.submits[0]!.message).toContain("[附件] 截图.png");
  });

  it("keeps the flow readable and writable when the start fails", async () => {
    const ledger = new MemoryFlowLedger();
    const state = await startFlowRuntime({
      ledger,
      runtime: new FakeFlowRuntime(),
      routerModel: unusedModel,
      listChannels: async () => { throw new Error("workspace index unavailable"); },
    });
    expect(state).toMatchObject({ running: false, error: "workspace index unavailable" });

    
    const box = await request("POST", "/channels", { kind: "container", name: "协作容器", projectId: PROJECT });
    expect(box.status).toBe(201);
    const boxed = (await box.json()) as FlowChannel;
    const refused = await request("POST", `/channels/${boxed.id}/messages`, { clientMessageId: "c0", text: "hi" });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: "VALIDATION" });

    const created = await request("POST", "/channels", {
      kind: "direct",
      name: "单聊",
      projectId: PROJECT,
      members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 0 }],
    });
    expect(created.status).toBe(201);
    const channel = (await created.json()) as FlowChannel;
    const sent = await request("POST", `/channels/${channel.id}/messages`, { clientMessageId: "c1", text: "hi" });
    expect(sent.status).toBe(201);
    const control = await request("POST", `/threads/t_missing/control`, { control: "stop", actionId: "x1" });
    expect(control.status).toBe(503);

    
    expect(await startFlowRuntime({ ledger, runtime: new FakeFlowRuntime(), routerModel: unusedModel, listChannels: async () => [] }))
      .toEqual({ running: true });
  });
});
