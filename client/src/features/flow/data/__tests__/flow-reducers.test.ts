import { describe, expect, it } from "vitest";
import { applyCard, applyEvents, applyLive, applySnapshot, emptyChannelState, prependHistory } from "../flow-reducers";
import { FLOW_WINDOW_MAX, type FlowEvent, type FlowMember } from "../flow-types";
import { AT, agent, msg, progressCard, snapshot } from "./flow-fixtures";

describe("flow reducers", () => {
  it("loads a snapshot with cursor, window and history position", () => {
    const state = applySnapshot(snapshot([msg(4), msg(5)]));
    expect(state.lastSeq).toBe(5);
    expect(state.window.map((e) => e.seq)).toEqual([4, 5]);
    expect(state.hasMore).toBe(true);
    expect(state.historyCursor).toBe(4);
  });

  it("drops duplicates and stops at the first missing seq", () => {
    const base = applySnapshot(snapshot([msg(1), msg(2)]));
    const dup = applyEvents(base, [msg(2), msg(1)]);
    expect(dup.applied).toBe(0);
    expect(dup.state).toBe(base);

    const gap = applyEvents(base, [msg(3), msg(5), msg(6)]);
    expect(gap.gap).toBe(true);
    expect(gap.applied).toBe(1);
    expect(gap.state.lastSeq).toBe(3);
    expect(gap.state.window.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("card.updated replaces only the card table; the window keeps its identity", () => {
    const posted = { seq: 2, channelId: "c1", type: "card.posted", at: AT, actor: agent, payload: { card: progressCard(0) } } as FlowEvent;
    const base = applyEvents(applySnapshot(snapshot([msg(1)])), [posted]).state;
    const updated = { seq: 3, channelId: "c1", type: "card.updated", at: AT, actor: agent, payload: { card: progressCard(1, "resolved") } } as FlowEvent;
    const next = applyEvents(base, [updated]).state;
    expect(next.window).toBe(base.window);
    expect(next.cards["card-1"].state).toBe("resolved");
    expect(next.lastSeq).toBe(3);

    
    const stale = applyCard(next, progressCard(0));
    expect(stale).toBe(next);
  });

  it("live.card only touches liveCards and coalesces identical values", () => {
    const base = applySnapshot(snapshot([msg(1)]));
    const live = applyLive(base, [{ type: "live.card", channelId: "c1", cardId: "card-1", percent: 40 }]);
    expect(live.window).toBe(base.window);
    expect(live.cards).toBe(base.cards);
    expect(live.liveCards["card-1"].percent).toBe(40);
    expect(applyLive(live, [{ type: "live.card", channelId: "c1", cardId: "card-1", percent: 40 }])).toBe(live);
  });

  it("live.work keeps the member's current work and drops it on idle", () => {
    const base = applySnapshot(snapshot([msg(1)]));
    const working = applyLive(base, [{
      type: "live.work", channelId: "c1", agentId: "che", sessionId: "s1", status: "working",
      activity: "npx vitest run SessionAgeLabel.test.tsx",
      points: [{ id: "c1", at: AT, kind: "exec", text: "npx vitest run", state: "running" }],
      counts: { all: 1, writes: 1, risky: 0, failed: 0 },
      since: AT,
    }]);
    expect(working.memberWork.che).toMatchObject({ agentId: "che", status: "working", sessionId: "s1" });
    expect(working.memberWork.che!.activity).toBe("npx vitest run SessionAgeLabel.test.tsx");
    
    expect(working.window).toBe(base.window);
    expect(working.liveCards).toBe(base.liveCards);
    
    expect(applyLive(working, [{ type: "live.work", channelId: "c1", agentId: "che", sessionId: "s1", status: "working", activity: "npx vitest run SessionAgeLabel.test.tsx", points: working.memberWork.che!.points, counts: working.memberWork.che!.counts, since: AT }])).toBe(working);

    const idle = applyLive(working, [{ type: "live.work", channelId: "c1", agentId: "che", sessionId: "s1", status: "idle" }]);
    expect(idle.memberWork.che).toBeUndefined();
    
    expect(applyLive(idle, [{ type: "live.work", channelId: "c1", agentId: "che", sessionId: "s1", status: "idle" }])).toBe(idle);
  });

  it("live.work idle settles the member at the durable cursor it ended on", () => {
    const base = applyEvents(applySnapshot(snapshot([msg(1)])), [msg(2), msg(3)]).state;
    expect(base.settled).toEqual({});
    const working = (state: typeof base, sessionId: string) =>
      applyLive(state, [{ type: "live.work", channelId: "c1", agentId: "che", sessionId, status: "working", since: AT }]);
    const idle = (state: typeof base, sessionId: string) =>
      applyLive(state, [{ type: "live.work", channelId: "c1", agentId: "che", sessionId, status: "idle" }]);

    const done = idle(working(base, "s1"), "s1");
    expect(done.memberWork.che).toBeUndefined();
    expect(done.settled.che).toBe(3);
    expect(done.window).toBe(base.window);
    expect(idle(done, "s1")).toBe(done);

    
    const nextRound = applyEvents(done, [msg(4)]).state;
    expect(idle(working(nextRound, "s2"), "s2").settled.che).toBe(4);
  });

  it("records routing receipts and delivery by message id", () => {
    const base = applySnapshot(snapshot([msg(1)]));
    const route = { seq: 2, channelId: "c1", type: "route.decided", at: AT, actor: { kind: "system" }, payload: { messageIds: ["msg-1"], action: "new_thread", threadId: "t1", agentId: "che", label: "阿澈 接手" } } as FlowEvent;
    const delivery = { seq: 3, channelId: "c1", type: "delivery.accepted", at: AT, actor: { kind: "system" }, payload: { threadId: "t1", batchId: "b", runId: "r", messageIds: ["msg-1"] } } as FlowEvent;
    const next = applyEvents(base, [route, delivery]).state;
    expect(next.receipts["msg-1"]!.map((r) => r.label)).toEqual(["阿澈 接手"]);
    const second = { ...route, seq: 4, payload: { messageIds: ["msg-1"], action: "reply", agentId: "bei", label: "小北 回复" } } as FlowEvent;
    const both = applyEvents(next, [second, { ...second, seq: 5 } as FlowEvent]).state;
    expect(both.receipts["msg-1"]!.map((r) => r.label)).toEqual(["阿澈 接手", "小北 回复"]);
    expect(next.delivered["msg-1"]).toEqual(["thread:t1"]);
    expect(next.window).toBe(base.window);
  });

  it("maps the echo of an optimistic message back to its clientMessageId", () => {
    const next = applyEvents(emptyChannelState("c1"), [msg(1, "hi", { clientMessageId: "cm-1" })]).state;
    expect(next.clientIds["cm-1"]).toBe("msg-1");
  });

  it("prepends history pages and stops when a page moves nothing", () => {
    const base = applySnapshot(snapshot([msg(51), msg(52)]));
    const older = prependHistory(base, { events: [msg(49), msg(50)], hasMore: true });
    expect(older.window.map((e) => e.seq)).toEqual([49, 50, 51, 52]);
    expect(older.historyCursor).toBe(49);
    expect(older.hasMore).toBe(true);
    const stuck = prependHistory(older, { events: [msg(50)], hasMore: true });
    expect(stuck.hasMore).toBe(false);
  });

  it("history pages of table-only events still advance the cursor", () => {
    const base = applySnapshot(snapshot([msg(10)]));
    const route = { seq: 9, channelId: "c1", type: "route.decided", at: AT, actor: { kind: "system" }, payload: { messageIds: [], action: "reply", label: "x" } } as FlowEvent;
    const next = prependHistory(base, { events: [route], hasMore: true });
    expect(next.window).toHaveLength(1);
    expect(next.historyCursor).toBe(9);
    expect(next.hasMore).toBe(true);
  });

  it("member.updated replaces the employee and the person, and adds no row", () => {
    const joinedMember: FlowMember = { agentId: "che", name: "阿澈", role: "前端", hue: 262, joinedSeq: 0 };
    const joined = { seq: 2, channelId: "c1", type: "member.joined", at: AT, actor: { kind: "system" }, payload: { member: joinedMember } } as FlowEvent;
    const base = applyEvents(applySnapshot(snapshot([msg(1)])), [joined]).state;
    expect(base.members).toEqual([joinedMember]);

    const edited: FlowMember = { ...joinedMember, role: "后端", hue: 20 };
    const updated = { seq: 3, channelId: "c1", type: "member.updated", at: AT, actor: { kind: "system" }, payload: { member: edited } } as FlowEvent;
    const next = applyEvents(base, [updated]).state;

    
    expect(next.members).toEqual([edited]);
    expect(next.people.che).toEqual(edited);
    
    
    expect(next.window).toBe(base.window);
    expect(next.window.map((e) => e.seq)).toEqual([1, 2]);
    expect(next.lastSeq).toBe(3);
    
    expect(next.cards).toBe(base.cards);
    expect(next.threads).toBe(base.threads);
  });

  it("an older page backfills people from a member.updated event without adding a row", () => {
    const base = applySnapshot(snapshot([msg(10)]));
    expect(base.people.bei).toBeUndefined();
    const bei: FlowMember = { agentId: "bei", name: "小北", role: "测试", hue: 20, joinedSeq: 7 };
    const joined = { seq: 7, channelId: "c1", type: "member.joined", at: AT, actor: { kind: "system" }, payload: { member: bei } } as FlowEvent;
    const edited = { seq: 8, channelId: "c1", type: "member.updated", at: AT, actor: { kind: "system" }, payload: { member: { ...bei, role: "运维" } } } as FlowEvent;

    const next = prependHistory(base, { events: [joined, edited], hasMore: true });

    
    expect(next.people.bei.role).toBe("运维");
    expect(next.window.map((e) => e.seq)).toEqual([7, 10]);
    expect(next.historyCursor).toBe(7);
  });

  it("an older page never rolls back a person the snapshot already knows", () => {
    const base = applySnapshot(snapshot([msg(10)]));
    const stale = { seq: 8, channelId: "c1", type: "member.updated", at: AT, actor: { kind: "system" }, payload: { member: { agentId: "che", name: "阿澈", role: "旧", hue: 1, joinedSeq: 0 } } } as FlowEvent;

    const next = prependHistory(base, { events: [stale], hasMore: true });

    expect(next.people.che.role).toBe("前端");
    expect(next.members).toBe(base.members);
    expect(next.window.map((e) => e.seq)).toEqual([10]);
    
    expect(next.historyCursor).toBe(8);
  });

  it("caps the window and moves the history cursor past trimmed rows", () => {
    const events = Array.from({ length: FLOW_WINDOW_MAX + 5 }, (_, i) => msg(i + 1));
    const state = applyEvents(applySnapshot(snapshot([])), events).state;
    expect(state.window).toHaveLength(FLOW_WINDOW_MAX);
    expect(state.window[0].seq).toBe(6);
    expect(state.historyCursor).toBe(6);
    expect(state.hasMore).toBe(true);
  });
});
