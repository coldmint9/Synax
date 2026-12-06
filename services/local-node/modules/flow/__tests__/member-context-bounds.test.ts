



import { describe, expect, it } from "vitest";
import { FLOW_HANDOVER_MAX_CHARS, FLOW_HANDOVER_OWN_POSTS, renderMemberHandover } from "../member-handover-policy.js";
import type { FlowMemberInboxItem } from "../member-inbox-service.js";
import { memberContextCap, memberSessionRotation } from "../member-turn-policy.js";
import { acceptBatch, appendEntries, batchEntries, selectBatch, trimDelivered } from "../mailbox-service.js";
import { emptyMailbox, type FlowMailbox } from "../thread-repository.js";

const rotate = (total: number, limit: number | null) =>
  memberSessionRotation({ contextUsage: { total, limit }, turns: 1, sessionFingerprint: "f", currentFingerprint: "f" });

describe("member session rotation", () => {
  it("caps a large window at 128K tokens", () => {
    expect(memberContextCap(1_000_000)).toBe(128_000);
    expect(rotate(130_000, 1_000_000)).toBe("context");
    expect(rotate(120_000, 1_000_000)).toBeNull();
  });

  it("uses half of a small window", () => {
    expect(rotate(90_000, 200_000)).toBeNull();
    expect(rotate(110_000, 200_000)).toBe("context");
  });

  it("keeps the absolute cap when the window is unknown, and the ratio for older runtimes", () => {
    expect(rotate(130_000, null)).toBe("context");
    expect(memberSessionRotation({ contextRatio: 0.6, turns: 1, currentFingerprint: "f" })).toBe("context");
    expect(memberSessionRotation({ contextRatio: 0.4, turns: 40, currentFingerprint: "f" })).toBe("turns");
    expect(memberSessionRotation({ contextUsage: { total: 1, limit: 1 }, turns: 1, sessionFingerprint: "a", currentFingerprint: "b" })).toBe("config");
  });
});

describe("member handover note", () => {
  const entry = (index: number, text: string): FlowMemberInboxItem =>
    ({ index, origin: "agent", messageId: `m${index}`, text, at: "", kind: "user_message", threadId: "t1" });

  it("carries the member's last posts and inbox, bounded", () => {
    const posts = Array.from({ length: 12 }, (_, i) => `发言 ${i} ${"字".repeat(300)}`);
    const inbox = Array.from({ length: 15 }, (_, i) => entry(i + 1, `收件 ${i} ${"字".repeat(300)}`));
    const text = renderMemberHandover({ reason: "context", previousSessionId: "ars_old", ownPosts: posts, recentInbox: inbox });
    expect(text.length).toBeLessThanOrEqual(FLOW_HANDOVER_MAX_CHARS);
    expect(text).toContain("ars_old");
    expect(text).toContain("上下文到了上限");
    expect(text).toContain("发言 11");
    expect(text).not.toContain(`发言 ${12 - FLOW_HANDOVER_OWN_POSTS - 1} `);
  });

  it("is short when there is little to hand over", () => {
    const text = renderMemberHandover({ reason: "turns", previousSessionId: "s", ownPosts: ["好的"], recentInbox: [entry(1, "改按钮")] });
    expect(text).toContain("- 好的");
    expect(text).toContain("用户消息 · t1：改按钮");
  });
});

describe("trimming delivered entries", () => {
  const box = (n: number, delivered: number): FlowMailbox => ({
    ...appendEntries(emptyMailbox("t1"), Array.from({ length: n }, (_, i) => ({ messageId: `m${i + 1}`, origin: "user" as const, text: `${i + 1}`, at: "" })))!,
    deliveredThrough: delivered,
  });

  it("keeps the newest delivered entries and every pending one", () => {
    const trimmed = trimDelivered(box(100, 90), 50)!;
    expect(trimmed.entries[0]!.index).toBe(41);
    expect(trimmed.entries.at(-1)!.index).toBe(100);
    expect(selectBatch(trimmed)).toMatchObject({ from: 91, through: 100 });
    expect(trimDelivered(box(30, 30), 50)).toBeUndefined();
  });

  it("never drops the batch accepted last, so its run can read it back", () => {
    const accepted = acceptBatch(box(200, 0), { from: 1, through: 200 }, 50);
    expect(accepted.deliveredThrough).toBe(200);
    expect(accepted.lastDelivered).toEqual({ from: 1, through: 200 });
    expect(batchEntries(accepted, { from: 1, through: 200 })).toHaveLength(200);
    
    const next = acceptBatch(appendEntries(accepted, [{ messageId: "x", origin: "user", text: "x", at: "" }])!, { from: 201, through: 201 }, 50);
    expect(next.entries[0]!.index).toBe(152);
    expect(batchEntries(next, { from: 201, through: 201 })).toHaveLength(1);
  });
});
