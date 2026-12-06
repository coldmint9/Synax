import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFlowOutbox, FLOW_OUTBOX_STORAGE_KEY, type FlowOutboxDeps } from "../flow-outbox";
import { applySnapshot } from "../flow-reducers";
import { useFlowStore } from "../flow-store";
import type { FlowPostMessageRequest, FlowPostMessageResponse } from "../flow-types";

type Post = (channelId: string, request: FlowPostMessageRequest, init?: { signal?: AbortSignal }) => Promise<FlowPostMessageResponse>;

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
}

function deps(postMessage: Post, storage = memoryStorage(), over: Partial<FlowOutboxDeps> = {}): FlowOutboxDeps {
  let n = 0;
  return {
    api: { postMessage },
    store: useFlowStore,
    storage,
    now: () => 1_000,
    id: () => `cm-${++n}`,
    backoff: () => 10,
    timeoutMs: 5_000,
    ...over,
  };
}

const AT = "2026-11-12T03:00:00.000Z";

beforeEach(() => {
  vi.useFakeTimers();
  useFlowStore.getState().reset();
});
afterEach(() => vi.useRealTimers());

describe("flow outbox", () => {
  it("retries a failed send with the same clientMessageId", async () => {
    const seen: string[] = [];
    const post = vi.fn<Post>(async (_c, request) => {
      seen.push(request.clientMessageId);
      if (seen.length === 1) throw new Error("offline");
      return { seq: 7, messageId: "m7", duplicate: seen.length > 2 };
    });
    const outbox = createFlowOutbox(deps(post));
    const item = outbox.send({ channelId: "c1", text: "修一下铃铛" });
    expect(useFlowStore.getState().outbox[item.clientMessageId].status).toBe("sending");

    await vi.advanceTimersByTimeAsync(20);
    expect(post).toHaveBeenCalledTimes(2);
    expect(new Set(seen)).toEqual(new Set([item.clientMessageId]));
    expect(useFlowStore.getState().outbox[item.clientMessageId]).toMatchObject({ status: "settled", seq: 7 });
    outbox.dispose();
  });

  it("settles and leaves the store once the ledger echo arrives", async () => {
    const post = vi.fn<Post>(async () => ({ seq: 2, messageId: "m2", duplicate: false }));
    const storage = memoryStorage();
    const outbox = createFlowOutbox(deps(post, storage));
    const item = outbox.send({ channelId: "c1", text: "hi", replyToThreadId: "t1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(post.mock.calls[0][1]).toEqual({ clientMessageId: item.clientMessageId, text: "hi", replyToThreadId: "t1" });
    
    expect(storage.data.has(FLOW_OUTBOX_STORAGE_KEY)).toBe(false);

    const state = applySnapshot({
      channel: { id: "c1", projectId: "p", kind: "direct", name: "g", memberCap: 3, headSeq: 2, createdAt: AT },
      members: [], threads: [], cards: [], live: [], readSeq: 0, headSeq: 2,
      events: [
        { seq: 1, channelId: "c1", type: "member.left", at: AT, actor: { kind: "system" }, payload: { agentId: "x" } },
        { seq: 2, channelId: "c1", type: "message.posted", at: AT, actor: { kind: "user" }, payload: { messageId: "m2", clientMessageId: item.clientMessageId, text: "hi" } },
      ],
    });
    useFlowStore.getState().setChannel("c1", state);
    expect(useFlowStore.getState().outbox[item.clientMessageId]).toBeUndefined();
    outbox.dispose();
  });

  it("marks a permanent rejection as failed and lets the user retry", async () => {
    const post = vi.fn<Post>(async () => {
      throw Object.assign(new Error("bad"), { statusCode: 400 });
    });
    const outbox = createFlowOutbox(deps(post));
    const item = outbox.send({ channelId: "c1", text: "x" });
    await vi.advanceTimersByTimeAsync(50);
    expect(post).toHaveBeenCalledTimes(1);
    expect(useFlowStore.getState().outbox[item.clientMessageId].status).toBe("failed");

    post.mockImplementation(async () => ({ seq: 3, messageId: "m3", duplicate: false }));
    outbox.retry(item.clientMessageId);
    await vi.advanceTimersByTimeAsync(0);
    expect(post.mock.calls[1][1].clientMessageId).toBe(item.clientMessageId);
    expect(useFlowStore.getState().outbox[item.clientMessageId].status).toBe("settled");
    outbox.dispose();
  });

  it("discard 清掉失败项：store 与 localStorage 都不再留着它，刷新也不会复活", async () => {
    const post = vi.fn<Post>(async () => {
      throw Object.assign(new Error("bad"), { statusCode: 400 });
    });
    const storage = memoryStorage();
    const outbox = createFlowOutbox(deps(post, storage));
    const item = outbox.send({ channelId: "c1", text: "发不出去" });
    await vi.advanceTimersByTimeAsync(50);
    expect(useFlowStore.getState().outbox[item.clientMessageId].status).toBe("failed");
    expect(storage.data.has(FLOW_OUTBOX_STORAGE_KEY)).toBe(true);

    outbox.discard(item.clientMessageId);
    expect(useFlowStore.getState().outbox[item.clientMessageId]).toBeUndefined();
    expect(storage.data.has(FLOW_OUTBOX_STORAGE_KEY)).toBe(false);
    outbox.dispose();

    
    const revived = createFlowOutbox(deps(post, storage));
    revived.resume();
    expect(useFlowStore.getState().outbox[item.clientMessageId]).toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
    revived.dispose();
  });

  it("restores unsent items after a reload and resends them with the same key", async () => {
    const storage = memoryStorage();
    const pending = vi.fn<Post>(() => new Promise(() => {}));
    const first = createFlowOutbox(deps(pending, storage));
    const item = first.send({ channelId: "c1", text: "刷新前发的" });
    first.dispose();
    const saved = JSON.parse(storage.data.get(FLOW_OUTBOX_STORAGE_KEY) ?? "[]");
    expect(saved).toHaveLength(1);
    expect(saved[0].clientMessageId).toBe(item.clientMessageId);

    
    useFlowStore.getState().reset();
    const post = vi.fn<Post>(async () => ({ seq: 9, messageId: "m9", duplicate: true }));
    const second = createFlowOutbox(deps(post, storage));
    second.resume();
    expect(useFlowStore.getState().outbox[item.clientMessageId]).toMatchObject({ text: "刷新前发的", channelId: "c1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1].clientMessageId).toBe(item.clientMessageId);
    expect(useFlowStore.getState().outbox[item.clientMessageId].status).toBe("settled");
    second.dispose();
  });

  it("drops persisted items that are too old to resend", () => {
    const storage = memoryStorage();
    storage.setItem(FLOW_OUTBOX_STORAGE_KEY, JSON.stringify([
      { clientMessageId: "old", channelId: "c1", text: "x", createdAt: 0, attempts: 1, status: "sending" },
    ]));
    const post = vi.fn<Post>();
    const outbox = createFlowOutbox(deps(post, storage, { now: () => 2 * 24 * 60 * 60 * 1000 }));
    outbox.resume();
    expect(useFlowStore.getState().outbox.old).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
    outbox.dispose();
  });
});
