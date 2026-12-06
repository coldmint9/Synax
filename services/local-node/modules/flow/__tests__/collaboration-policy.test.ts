import { describe, expect, it } from "vitest";
import {
  FLOW_RELAY_IDLE_MS,
  FlowProactiveBudget,
  correlationOfEntries,
  liveRelay,
  relayStep,
  type FlowRelayChain,
  hopOfEntries,
  hopOverCap,
  isEmptyWakeBack,
  messageHop,
  nextAgentHop,
  wakeDriver,
} from "../collaboration-policy.js";
import { checkPostDetail, checkPostShape } from "../member-voice.js";

describe("互聊跳数 (design §9.3)", () => {
  it("reads a payload hop, treating user messages as 0", () => {
    expect(messageHop({})).toBe(0);
    expect(messageHop({ hop: 3 })).toBe(3);
    expect(messageHop({ hop: 0 })).toBe(0);
    expect(messageHop({ hop: -2 })).toBe(0);
    expect(messageHop({ hop: 2.7 })).toBe(2);
    expect(messageHop({ hop: Number.NaN })).toBe(0);
  });

  it("takes a batch's highest hop, because that is what the reply answers", () => {
    expect(hopOfEntries([])).toBe(0);
    expect(hopOfEntries([{ hop: 1 }, {}, { hop: 3 }])).toBe(3);
    expect(hopOfEntries([{}, {}])).toBe(0);
    expect(nextAgentHop(0)).toBe(1);
    expect(nextAgentHop(3)).toBe(4);
  });

  it("lets the chain spend exactly its cap, then stops it", () => {
    
    expect(hopOverCap(4, 4)).toBe(false);
    expect(hopOverCap(5, 4)).toBe(true);
    expect(hopOverCap(1, 1)).toBe(false);
    expect(hopOverCap(2, 1)).toBe(true);
  });

  it("carries the chain id of the batch it replies to", () => {
    expect(correlationOfEntries([])).toBeUndefined();
    expect(correlationOfEntries([{ correlationId: "c1" }, {}])).toBe("c1");
    expect(correlationOfEntries([{ correlationId: "c1" }, { correlationId: "c2" }])).toBe("c2");
  });
});

describe("主动消息预算 (design §9.3)", () => {
  const clock = () => {
    let now = 1_000;
    return { now: () => now, advance: (ms: number) => { now += ms; } };
  };

  it("allows the budget, then holds the rest of the minute back", () => {
    const time = clock();
    const budget = new FlowProactiveBudget({ now: time.now });
    expect([1, 2, 3].map(() => budget.take("ch1:t1", 3))).toEqual([true, true, true]);
    expect(budget.take("ch1:t1", 3)).toBe(false);
    
    expect(budget.take("ch1:t2", 3)).toBe(true);
  });

  it("opens a fresh window after a minute", () => {
    const time = clock();
    const budget = new FlowProactiveBudget({ now: time.now });
    expect(budget.take("ch1:t1", 1)).toBe(true);
    expect(budget.take("ch1:t1", 1)).toBe(false);
    expect(budget.retryInMs("ch1:t1")).toBe(60_000);
    time.advance(59_999);
    expect(budget.take("ch1:t1", 1)).toBe(false);
    time.advance(1);
    expect(budget.take("ch1:t1", 1)).toBe(true);
  });

  it("reports how long the caller must wait, and forgets a thread on demand", () => {
    const time = clock();
    const budget = new FlowProactiveBudget({ now: time.now });
    expect(budget.retryInMs("ch1:t1")).toBe(0);
    budget.take("ch1:t1", 1);
    time.advance(15_000);
    expect(budget.retryInMs("ch1:t1")).toBe(45_000);
    budget.reset("ch1:t1");
    expect(budget.retryInMs("ch1:t1")).toBe(0);
    expect(budget.take("ch1:t1", 1)).toBe(true);
  });
});

describe("接力 relay", () => {
  const chain = (patch: Partial<FlowRelayChain> = {}): FlowRelayChain => ({
    chainId: "c1", rounds: 10, round: 3, holder: "b", state: "open", startedBy: "a", lastMessageId: "m3", updatedAt: new Date(0).toISOString(), ...patch,
  });

  it("starts only with a length and a next member, inside the bounds", () => {
    expect(relayStep({ live: null, holding: false })).toEqual({ kind: "none" });
    expect(relayStep({ live: null, holding: false, to: "b", rounds: 10 })).toEqual({ kind: "pass", round: 1, rounds: 10, start: true });
    expect(relayStep({ live: null, holding: false, to: "b" }).kind).toBe("refuse");
    expect(relayStep({ live: null, holding: false, rounds: 10 }).kind).toBe("refuse");
    expect(relayStep({ live: null, holding: false, to: "b", rounds: 1 }).kind).toBe("refuse");
    expect(relayStep({ live: null, holding: false, to: "b", rounds: 61 }).kind).toBe("refuse");
  });

  it("advances on the holder's post and ends itself on the last round", () => {
    expect(relayStep({ live: chain(), holding: true, to: "c" })).toEqual({ kind: "pass", round: 4, rounds: 10, start: false });
    expect(relayStep({ live: chain(), holding: true }).kind).toBe("refuse");
    expect(relayStep({ live: chain({ round: 9 }), holding: true })).toEqual({ kind: "end", round: 10, rounds: 10, state: "done" });
    expect(relayStep({ live: chain(), holding: true, stop: true })).toEqual({ kind: "end", round: 4, rounds: 10, state: "stopped" });
  });

  it("keeps one live chain per channel: a bystander's post neither moves nor forks it", () => {
    expect(relayStep({ live: chain(), holding: false })).toEqual({ kind: "none" });
    expect(relayStep({ live: chain(), holding: false, to: "c", rounds: 5 }).kind).toBe("refuse");
  });

  it("drops a chain whose holder went silent", () => {
    const c = chain();
    expect(liveRelay([c], 1_000)).toBe(c);
    expect(liveRelay([c], FLOW_RELAY_IDLE_MS)).toBeNull();
    expect(liveRelay([chain({ state: "done" })], 1_000)).toBeNull();
  });
});

describe("wake driver (互聊跳数 is a budget, not a target)", () => {
  it("needs a user request in the batch or an open 事项", () => {
    expect(wakeDriver({ batch: [{ kind: "user_message" }], thread: null })).toBe("user");
    expect(wakeDriver({ batch: [{ kind: "mention" }], thread: null })).toBeNull();
    expect(wakeDriver({ batch: [{ kind: "mention" }], thread: { status: "running" } })).toBe("thread");
    expect(wakeDriver({ batch: [{ kind: "user_message" }], thread: { status: "completed" } })).toBeNull();
    expect(wakeDriver({ batch: [], thread: { status: "waiting", closedAt: "x" } })).toBeNull();
  });

  it("does not wake back the colleague who woke this turn unless there is evidence", () => {
    const batch = [{ kind: "mention", fromAgentId: "a" }, { kind: "peer_inform", fromAgentId: "b" }];
    expect(isEmptyWakeBack({ batch, to: "a", hasEvidence: false })).toBe(true);
    expect(isEmptyWakeBack({ batch, to: "b", hasEvidence: false })).toBe(true);
    expect(isEmptyWakeBack({ batch, to: "c", hasEvidence: false })).toBe(false);
    expect(isEmptyWakeBack({ batch, to: "a", hasEvidence: true })).toBe(false);
  });
});

describe("post bubble shape", () => {
  it("accepts one or two plain lines, decimals and parentheses included", () => {
    expect(() => checkPostShape("按 (a) 走，耗时 3.5 小时。")).not.toThrow();
    expect(() => checkPostShape("结论：可以合。\n细节见卡片。")).not.toThrow();
  });

  it("refuses long text, lists, code blocks and extra lines", () => {
    expect(() => checkPostShape("字".repeat(201))).toThrow(/最多/);
    expect(() => checkPostShape("- 一\n- 二")).toThrow(/列表/);
    expect(() => checkPostShape("1. 基线")).toThrow(/列表/);
    expect(() => checkPostShape("（1）基线")).toThrow(/列表/);
    expect(() => checkPostShape("看这段 ```ts x```")).toThrow(/代码块/);
    expect(() => checkPostShape("一\n二\n三")).toThrow(/行/);
  });

  it("requires a titled body for detail", () => {
    expect(checkPostDetail(undefined)).toBeUndefined();
    expect(checkPostDetail({ title: " 清单 ", body: "x" })).toEqual({ title: "清单", body: "x" });
    expect(() => checkPostDetail({ title: "清单" })).toThrow(/title 和 body/);
  });
});
