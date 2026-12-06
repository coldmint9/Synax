import { describe, expect, it } from "vitest";
import type { FlowEvent, FlowMember, FlowThread } from "../../../../../packages/contracts/flow.js";
import type { FlowDigestModel } from "../channel-digest-model-adapter.js";
import {
  FLOW_CHANNEL_DIGEST_KEY,
  FLOW_DIGEST_FOLD_MAX_EVENTS,
  FLOW_DIGEST_KEEP_RECENT_MESSAGES,
  FLOW_DIGEST_MAX_CHARS,
  FLOW_DIGEST_MAX_ITEMS,
  digestBoundary,
  extractDigest,
  readChannelDigest,
  renderDigest,
  selectFoldWindow,
  type FlowChannelDigest,
} from "../channel-digest-policy.js";
import { FlowChannelDigestService } from "../channel-digest-service.js";
import { FlowSignalBus } from "../flow-signals.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowThreadRepository } from "../thread-repository.js";

const members: FlowMember[] = [{ agentId: "a1", name: "阿澈", role: "前端", hue: 0, joinedSeq: 0 }];

function message(seq: number, text = `第 ${seq} 条。后半句`, agentId?: string): FlowEvent {
  return {
    seq, channelId: "ch", type: "message.posted", at: "2026-11-16T00:00:00.000Z",
    actor: agentId ? { kind: "agent", agentId } : { kind: "user" },
    payload: { messageId: `m${seq}`, text },
  } as FlowEvent;
}

function completed(seq: number, brief: string): FlowEvent {
  const thread = { id: `t${seq}`, title: brief, brief, status: "completed" } as FlowThread;
  return { seq, channelId: "ch", type: "thread.updated", at: "", actor: { kind: "system" }, payload: { thread } } as FlowEvent;
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => message(from + i));

describe("channel digest policy", () => {
  it("keeps the newest 20 messages verbatim", () => {
    const tail = range(1, 50);
    expect(digestBoundary(tail)).toBe(50 - FLOW_DIGEST_KEEP_RECENT_MESSAGES + 1);
    
    expect(digestBoundary(range(1, 10))).toBe(1);
  });

  it("folds only once 40 messages or 8000 characters scrolled out", () => {
    expect(selectFoldWindow(range(1, 39), members)).toBeNull();
    expect(selectFoldWindow(range(1, 40), members)?.throughSeq).toBe(40);
    
    const long = Array.from({ length: 35 }, (_, i) => message(i + 1, "长".repeat(1000)));
    expect(selectFoldWindow(long, members)?.throughSeq).toBe(35);
    expect(selectFoldWindow(long.slice(0, 30), members)).toBeNull();
  });

  it("folds at most 200 events at a time", () => {
    const window = selectFoldWindow(range(1, 500), members)!;
    expect(window.throughSeq).toBe(FLOW_DIGEST_FOLD_MAX_EVENTS);
    expect(window.events).toHaveLength(FLOW_DIGEST_FOLD_MAX_EVENTS);
  });

  it("bounds every category and the whole text", () => {
    const many = Array.from({ length: 30 }, (_, i) => `条目 ${i} ${"字".repeat(200)}`);
    const { items, text } = renderDigest({ decisions: many, conventions: many, openQuestions: many, context: many });
    expect(items.decisions.length).toBeLessThanOrEqual(FLOW_DIGEST_MAX_ITEMS);
    expect(text.length).toBeLessThanOrEqual(FLOW_DIGEST_MAX_CHARS);
    
    expect(items.context.at(-1)).toContain("条目 29");
    expect(Math.max(...text.split("\n").map((l) => l.length))).toBeLessThanOrEqual(122);
  });

  it("extracts user asks and finished work when the model is unavailable", () => {
    const items = extractDigest({ decisions: ["旧结论"], conventions: ["用中文"], openQuestions: [], context: [] }, [
      message(1, "把按钮改蓝。顺便看下间距"),
      message(2, "好的", "a1"),
      completed(3, "按钮改蓝"),
    ]);
    expect(items.context).toEqual(["用户：把按钮改蓝。"]);
    expect(items.decisions).toEqual(["旧结论", "已完成：按钮改蓝"]);
    expect(items.conventions).toEqual(["用中文"]);
  });
});

describe("FlowChannelDigestService", () => {
  async function room(messages: number) {
    const ledger = new MemoryFlowLedger();
    await ledger.createChannel({ channel: { id: "ch", projectId: "p1", kind: "container", name: "主线", memberCap: 5 }, members });
    await ledger.append("ch", Array.from({ length: messages }, (_, i) => ({
      type: "message.posted" as const, actor: { kind: "user" as const }, payload: { messageId: `m${i + 1}`, text: `第 ${i + 1} 条。` },
    })));
    const repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
    return { ledger, repo };
  }
  const stored = async (ledger: MemoryFlowLedger) => readChannelDigest((await ledger.getMeta("ch", FLOW_CHANNEL_DIGEST_KEY))?.value);

  it("writes the model's digest where the router reads it", async () => {
    const { ledger, repo } = await room(70);
    const seen: string[][] = [];
    const model: FlowDigestModel = { fold: async (input) => { seen.push(input.lines); return { decisions: ["按钮用蓝色"], conventions: [], openQuestions: [], context: [] }; } };
    const digest = new FlowChannelDigestService({ repo, model, now: () => "t" });
    await digest.sweep([await ledger.getChannel("ch")]);
    const value = (await stored(ledger))!;
    expect(value).toMatchObject({ version: 1, throughSeq: 50, source: "model", at: "t" });
    expect(value.text).toContain("按钮用蓝色");
    
    expect(seen[0]!.join("\n")).not.toContain("第 51 条");

  });

  it("falls back to the extract when the model fails", async () => {
    const { ledger, repo } = await room(70);
    const errors: string[] = [];
    const digest = new FlowChannelDigestService({ repo, model: { fold: async () => { throw new Error("down"); } }, onError: (s) => errors.push(s) });
    await digest.sweep([await ledger.getChannel("ch")]);
    const value = (await stored(ledger))!;
    expect(value.source).toBe("extract");
    
    expect(value.text).toContain("用户：第 50 条。");
    expect(value.throughSeq).toBe(50);
    expect(errors).toEqual(["digest model ch"]);
  });

  it("is idempotent and only moves forward", async () => {
    const { ledger, repo } = await room(70);
    let calls = 0;
    const model: FlowDigestModel = { fold: async () => { calls += 1; return { decisions: [`第 ${calls} 次`], conventions: [], openQuestions: [], context: [] }; } };
    const digest = new FlowChannelDigestService({ repo, model });
    const channel = await ledger.getChannel("ch");
    await Promise.all([digest.sweep([channel]), digest.sweep([channel])]);
    await digest.sweep([channel]);
    expect(calls).toBe(1);
    
    const newer: FlowChannelDigest = { ...(await stored(ledger))!, throughSeq: 60 };
    const record = (await ledger.getMeta("ch", FLOW_CHANNEL_DIGEST_KEY))!;
    await ledger.putMeta("ch", FLOW_CHANNEL_DIGEST_KEY, newer, record.version);
    await ledger.append("ch", [{ type: "message.posted", actor: { kind: "user" }, payload: { messageId: "late", text: "再来一条" } }]);
    await new FlowChannelDigestService({ repo, model }).sweep([await ledger.getChannel("ch")]);
    expect((await stored(ledger))!.throughSeq).toBe(60);
  });

  it("does nothing until enough history scrolled out", async () => {
    const { ledger, repo } = await room(30);
    const digest = new FlowChannelDigestService({ repo, model: null });
    await digest.sweep([await ledger.getChannel("ch")]);
    expect(await stored(ledger)).toBeNull();
  });
});
