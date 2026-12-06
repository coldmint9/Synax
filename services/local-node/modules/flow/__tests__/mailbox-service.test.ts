import { describe, expect, it } from "vitest";
import { appendEntries, composeBatchInput, flowBatchId, FlowMailboxService, selectBatch } from "../mailbox-service.js";
import { FlowMemberInboxService, memberInboxKey, type FlowMemberInbox } from "../member-inbox-service.js";
import { emptyMailbox, type FlowMailItem, type FlowMailbox, type FlowThreadRepository } from "../thread-repository.js";

const item = (messageId: string, origin: FlowMailItem["origin"], extra: Partial<FlowMailItem> = {}): Omit<FlowMailItem, "index"> => ({
  messageId, origin, text: `text ${messageId}`, at: `2026-11-12T00:00:0${messageId.slice(-1)}Z`, ...extra,
});

function box(items: Array<Omit<FlowMailItem, "index">>, deliveredThrough = 0): FlowMailbox {
  return { ...appendEntries(emptyMailbox("t1"), items)!, deliveredThrough };
}

describe("mailbox batching (design §7.1)", () => {
  it("takes the longest same-origin run after the cursor", () => {
    const m = box([item("m1", "user"), item("m2", "user"), item("m3", "agent"), item("m4", "user")]);
    expect(selectBatch(m)).toEqual({ batchId: "t1:1-2", from: 1, through: 2, origin: "user" });
    expect(selectBatch({ ...m, deliveredThrough: 2 })).toEqual({ batchId: "t1:3-3", from: 3, through: 3, origin: "agent" });
    expect(selectBatch({ ...m, deliveredThrough: 3 })).toEqual({ batchId: "t1:4-4", from: 4, through: 4, origin: "user" });
    expect(selectBatch({ ...m, deliveredThrough: 4 })).toBeNull();
  });

  it("derives the batch id from the range", () => {
    expect(flowBatchId("t9", 3, 7)).toBe("t9:3-7");
  });

  it("leaves over-budget entries queued without clipping their text or files", () => {
    const files = (prefix: string) => Array.from({ length: 9 }, (_, index) => ({
      assetId: `${prefix}${index}`, mediaType: "image/png", name: `${prefix}${index}.png`, size: 10,
    }));
    const firstFiles = files("first");
    const laterFiles = files("later");
    const long = "原".repeat(16_000);
    const mailbox = box([
      item("m1", "user", { attachments: firstFiles }),
      item("m2", "user", { attachments: firstFiles }),
      item("m3", "user", { attachments: laterFiles, text: long }),
      item("m4", "user", { text: long }),
    ]);
    expect(selectBatch(mailbox)).toMatchObject({ from: 1, through: 2 });
    expect(selectBatch({ ...mailbox, deliveredThrough: 2 })).toMatchObject({ from: 3, through: 3 });
    expect(selectBatch({ ...mailbox, deliveredThrough: 3 })).toMatchObject({ from: 4, through: 4 });
    expect(mailbox.entries[2]).toMatchObject({ text: long, attachments: laterFiles });
  });

  it("advances past a single legacy source larger than the combined text budget", () => {
    const text = "原".repeat(40_000) + "\n最后一行必须保留";
    const mailbox = box([item("m1", "user", { text }), item("m2", "user")]);
    expect(selectBatch(mailbox)).toMatchObject({ from: 1, through: 1 });
    expect(composeBatchInput([mailbox.entries[0]!])).toContain(text);
    expect(selectBatch({ ...mailbox, deliveredThrough: 1 })).toMatchObject({ from: 2, through: 2 });
  });

  it("appends idempotently by message id with contiguous indexes", () => {
    const m = box([item("m1", "user")]);
    expect(appendEntries(m, [item("m1", "user")])).toBeUndefined();
    const next = appendEntries(m, [item("m2", "user"), item("m2", "user")])!;
    expect(next.entries.map((e) => [e.index, e.messageId])).toEqual([[1, "m1"], [2, "m2"]]);
  });

  it("merges a batch into one timestamped input, original text verbatim, focus annotated apart", () => {
    const text = "把登录页 *按钮* 改成蓝色\n第二行原文";
    const input = composeBatchInput([
      { index: 1, ...item("m1", "user", { text, focus: "只看按钮颜色" }) },
      { index: 2, ...item("m2", "user", { text: "再加个 loading" }) },
    ]);
    expect(input).toContain(text);
    expect(input).toContain("[2026-11-12T00:00:01Z] 用户：");
    expect(input).toContain("[2026-11-12T00:00:02Z] 用户：");
    expect(input).toContain("[系统标注] 本次投递关注：只看按钮颜色");
    
    expect(input.split("\n")).toContain("[系统标注] 本次投递关注：只看按钮颜色");
    expect(input.indexOf(text) < input.indexOf("[系统标注]")).toBe(true);
  });
});

describe("a refused batch does not silence later messages", () => {
  const refusal = {
    batchId: "t1:1-1",
    from: 1,
    through: 1,
    origin: "user" as const,
    reason: "Agent runtime resource not found: acb_stale",
    at: "2026-11-19T00:00:01Z",
  };

  function harness() {
    const state = { mailbox: box([item("m1", "user")]), inbox: undefined as FlowMemberInbox | undefined };
    state.mailbox = { ...state.mailbox, blocked: refusal };
    const repo = {
      updateMailbox: async (
        _channelId: string,
        _threadId: string,
        mutate: (mailbox: FlowMailbox) => FlowMailbox | undefined,
      ) => {
        const next = mutate(state.mailbox);
        if (next) state.mailbox = next;
        return state.mailbox;
      },
      read: async (_channelId: string, key: string) =>
        key === memberInboxKey("ag1") ? state.inbox : undefined,
      mutate: async (
        _channelId: string,
        key: string,
        mutate: (value: FlowMemberInbox | undefined) => FlowMemberInbox | undefined,
      ) => {
        if (key !== memberInboxKey("ag1")) return undefined;
        const next = mutate(state.inbox);
        if (next) state.inbox = next;
        return next;
      },
    };
    return { state, repo: repo as unknown as FlowThreadRepository };
  }

  it("clears a thread block when the user sends another message", async () => {
    const { state, repo } = harness();
    const service = new FlowMailboxService({ repo, delivery: {} as never });

    await service.enqueue("c1", "t1", [item("m2", "user")]);

    expect(state.mailbox.blocked).toBeNull();
    expect(state.mailbox.entries.map((entry) => entry.index)).toEqual([1, 2]);
  });

  it("keeps a thread block when only an agent posts", async () => {
    const { state, repo } = harness();
    const service = new FlowMailboxService({ repo, delivery: {} as never });

    await service.enqueue("c1", "t1", [item("m2", "agent")]);

    expect(state.mailbox.blocked).toEqual(refusal);
  });

  it("clears a member inbox block when new input arrives", async () => {
    const { state, repo } = harness();
    const service = new FlowMemberInboxService({ repo, delivery: {} as never });
    state.inbox = { ...(await service.get("c1", "ag1")), blocked: refusal };
    await service.enqueue("c1", "ag1", [
      { kind: "user_message", messageId: "m2", text: "hello", at: "2026-11-19T00:00:02Z" },
    ]);

    const inbox = await service.get("c1", "ag1");
    expect(inbox.blocked).toBeNull();
    expect(inbox.entries.map((entry) => entry.index)).toEqual([1]);
  });
});
