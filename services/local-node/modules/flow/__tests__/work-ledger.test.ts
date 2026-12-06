import { describe, expect, it } from "vitest";
import { FlowSignalBus } from "../flow-signals.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowThreadRepository } from "../thread-repository.js";
import { flowWorkId, FlowWorkLedger } from "../work-ledger.js";

const CH = "ch";

async function boot() {
  const ledger = new MemoryFlowLedger();
  await ledger.createChannel({
    channel: { id: CH, projectId: "p1", kind: "container", name: "群", memberCap: 8 },
    members: [],
  });
  const repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
  return { ledger, repo, works: new FlowWorkLedger(repo, () => "2026-11-15T00:00:00.000Z") };
}

describe("flow work ledger", () => {
  it("names a work by channel, messages and focus, never by member", () => {
    expect(flowWorkId(CH, ["b", "a"])).toBe(flowWorkId(CH, ["a", "b"]));
    expect(flowWorkId(CH, ["a"], "页面")).not.toBe(flowWorkId(CH, ["a"], "接口"));
    expect(flowWorkId(CH, ["a"])).not.toBe(flowWorkId("other", ["a"]));
  });

  it("keeps the first owner when a second decision assigns the same work", async () => {
    const { works } = await boot();
    const workId = flowWorkId(CH, ["m1"]);
    const first = await works.assign({ channelId: CH, workId, messageIds: ["m1"], ownerAgentId: "a1" });
    const second = await works.assign({ channelId: CH, workId, messageIds: ["m1"], ownerAgentId: "a2" });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.work.ownerAgentId).toBe("a1");
  });

  it("lets only the owner claim, and keeps the first thread binding", async () => {
    const { works } = await boot();
    const workId = flowWorkId(CH, ["m1"]);
    await works.assign({ channelId: CH, workId, messageIds: ["m1"], ownerAgentId: "a1" });
    expect((await works.claim({ channelId: CH, workId, agentId: "a2" })).ok).toBe(false);
    expect((await works.claim({ channelId: CH, workId, agentId: "a1" })).ok).toBe(true);
    await works.bindThread(CH, workId, "t_first");
    await works.bindThread(CH, workId, "t_second");
    expect((await works.get(CH, workId))?.threadId).toBe("t_first");
  });

  it("moves ownership with a new epoch and fences the old owner", async () => {
    const { works } = await boot();
    const workId = flowWorkId(CH, ["m1"]);
    await works.assign({ channelId: CH, workId, messageIds: ["m1"], ownerAgentId: "a1" });
    const moved = await works.transfer(CH, workId, "a2");
    expect(moved).toMatchObject({ ownerAgentId: "a2", epoch: 2 });
    expect((await works.claim({ channelId: CH, workId, agentId: "a1" })).ok).toBe(false);
    expect((await works.claim({ channelId: CH, workId, agentId: "a2" })).ok).toBe(true);
  });

  it("opens a work when its first claim comes from a member", async () => {
    const { works } = await boot();
    const workId = flowWorkId(CH, ["m1"], "页面");
    const claim = await works.claim({ channelId: CH, workId, agentId: "a1", messageIds: ["m1"], focus: "页面" });
    expect(claim).toMatchObject({ ok: true, work: { ownerAgentId: "a1", epoch: 1, focus: "页面" } });
    expect((await works.claim({ channelId: CH, workId, agentId: "a2" })).ok).toBe(false);
  });

  it("keeps the workspace a work was assigned in, and records it on a first claim", async () => {
    const { works } = await boot();
    const assigned = flowWorkId(CH, ["m1"]);
    await works.assign({ channelId: CH, workId: assigned, messageIds: ["m1"], ownerAgentId: "a1", projectId: "ws_chatbot" });
    
    await works.assign({ channelId: CH, workId: assigned, messageIds: ["m1"], ownerAgentId: "a2" });
    expect((await works.get(CH, assigned))?.projectId).toBe("ws_chatbot");

    const claimed = flowWorkId(CH, ["m2"]);
    const claim = await works.claim({ channelId: CH, workId: claimed, agentId: "a1", messageIds: ["m2"], projectId: "ws_finance" });
    expect(claim).toMatchObject({ ok: true, work: { projectId: "ws_finance" } });
    
    const plainId = flowWorkId(CH, ["m3"]);
    await works.claim({ channelId: CH, workId: plainId, agentId: "a1", messageIds: ["m3"] });
    expect((await works.get(CH, plainId))?.projectId).toBeUndefined();
  });
});
