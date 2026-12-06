






import { describe, expect, it, vi } from "vitest";
import type { FlowRuntimePort } from "../delivery-adapter.js";
import { FlowSignalBus } from "../flow-signals.js";
import {
  FlowMemberSessionService,
  memberSessionId,
  memberSessionKey,
  type FlowMemberSessionRecord,
} from "../member-session-service.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowThreadRepository } from "../thread-repository.js";

const CHANNEL = "d1";
const AGENT = "a1";


function runtime(onDelete?: (sessionId: string) => Promise<void>) {
  const deleted: string[] = [];
  const port = {
    async deleteSession(sessionId: string) {
      if (onDelete) await onDelete(sessionId);
      deleted.push(sessionId);
    },
  } as unknown as FlowRuntimePort;
  return { port, deleted };
}

function harness(onDelete?: (sessionId: string) => Promise<void>) {
  const ledger = new MemoryFlowLedger();
  const signals = new FlowSignalBus();
  const repo = new FlowThreadRepository({ ledger, signals });
  const { port, deleted } = runtime(onDelete);
  const sessions = new FlowMemberSessionService({
    repo,
    runtime: port,
    defaultProfileId: "builtin",
    now: () => "2026-11-26T00:00:00.000Z",
  });
  return { ledger, repo, sessions, deleted };
}

async function seed(
  ledger: MemoryFlowLedger,
  repo: FlowThreadRepository,
  retired: string[] = ["ars_flow_member_earlier"],
  epoch = 1,
): Promise<FlowMemberSessionRecord> {
  await ledger.createChannel({
    channel: { id: CHANNEL, projectId: "p1", kind: "direct", name: "阿澈", memberCap: 2 },
    members: [{ agentId: AGENT, name: "阿澈", role: "前端", hue: 10, joinedSeq: 0 }],
  });
  const record: FlowMemberSessionRecord = {
    agentId: AGENT,
    sessionId: memberSessionId(CHANNEL, AGENT, epoch),
    epoch,
    fingerprint: "fp",
    created: true,
    turns: 7,
    
    
    retired: [...retired],
    handover: { epoch: 1, previousSessionId: "ars_older", reason: "context", text: "旧的说明", at: "2026-11-01T00:00:00.000Z" },
  };
  await repo.mutate<FlowMemberSessionRecord>(CHANNEL, `member-session:${AGENT}`, () => record);
  return record;
}

describe("FlowMemberSessionService.forget", () => {
  it("rotates to a new epoch and deletes the old session, so Work cannot reach it", async () => {
    const { ledger, repo, sessions, deleted } = harness();
    const first = await seed(ledger, repo);

    const next = (await sessions.forget(CHANNEL, AGENT))!;

    
    
    expect(deleted).toEqual([first.sessionId, "ars_flow_member_earlier"]);
    
    expect(next.epoch).toBe(2);
    expect(next.sessionId).toBe(memberSessionId(CHANNEL, AGENT, 2));
    expect(next.sessionId).not.toBe(first.sessionId);
    
    expect(next.retired).toEqual([]);
    expect(next.retired).not.toContain(first.sessionId);
    
    expect(next.handover).toMatchObject({ reason: "cleared", epoch: 2, previousSessionId: first.sessionId });
    
    expect(next.handover!.text).toContain("聊天记录已清空");
    expect(next.handover!.text).not.toContain("旧的说明");
    
    expect(next.created).toBe(false);
    expect(next.turns).toBe(0);

    
    expect(await sessions.get(CHANNEL, AGENT)).toEqual(next);
    expect((await sessions.list(CHANNEL)).map((record) => record.epoch)).toEqual([2]);
  });

  it("throws when the old session cannot be deleted, after the memory is already gone", async () => {
    const { ledger, repo, sessions, deleted } = harness(async () => {
      throw new Error("session store unavailable");
    });
    const first = await seed(ledger, repo);

    await expect(sessions.forget(CHANNEL, AGENT)).rejects.toThrow(/session store unavailable/);

    
    expect(deleted).toEqual([]);
    const stored = (await sessions.get(CHANNEL, AGENT))!;
    expect(stored.epoch).toBe(2);
    expect(stored.sessionId).not.toBe(first.sessionId);
  });

  it("keeps moving forward when the chat is cleared twice", async () => {
    const { ledger, repo, sessions, deleted } = harness();
    const first = await seed(ledger, repo);

    await sessions.forget(CHANNEL, AGENT);
    const twice = (await sessions.forget(CHANNEL, AGENT))!;

    
    
    expect(deleted).toEqual([first.sessionId, "ars_flow_member_earlier", first.sessionId, memberSessionId(CHANNEL, AGENT, 2)]);
    
    expect(deleted.filter((id) => id === memberSessionId(CHANNEL, AGENT, 2))).toHaveLength(1);
    expect(twice.epoch).toBe(3);
    
    expect(twice.retired).toEqual([]);
  });

  it("still rotates when the runtime cannot delete sessions at all", async () => {
    const ledger = new MemoryFlowLedger();
    const repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
    const sessions = new FlowMemberSessionService({
      repo,
      
      
      runtime: {} as FlowRuntimePort,
      defaultProfileId: "builtin",
    });
    const first = await seed(ledger, repo);

    const next = (await sessions.forget(CHANNEL, AGENT))!;

    expect(next.epoch).toBe(2);
    expect(next.sessionId).not.toBe(first.sessionId);
    
    expect((await sessions.get(CHANNEL, AGENT))!.retired).toEqual(["ars_flow_member_earlier"]);
  });

  it("deletes the sessions earlier rotations retired, then empties the list", async () => {
    const { ledger, repo, sessions, deleted } = harness();
    const first = await seed(ledger, repo);

    const next = (await sessions.forget(CHANNEL, AGENT))!;

    
    expect(deleted).toEqual([first.sessionId, "ars_flow_member_earlier"]);
    expect(deleted.filter((id) => id === first.sessionId)).toHaveLength(1);
    expect(deleted.filter((id) => id === "ars_flow_member_earlier")).toHaveLength(1);
    
    expect(next.retired).toEqual([]);
    expect((await sessions.get(CHANNEL, AGENT))!.retired).toEqual([]);
  });

  it("stops at the failing delete and finishes the rest on a retry", async () => {
    let calls = 0;
    const { ledger, repo, sessions, deleted } = harness(async (sessionId) => {
      calls += 1;
      if (calls === 2) throw new Error(`cannot delete ${sessionId}`);
    });
    const first = await seed(ledger, repo, ["ars_flow_member_a", "ars_flow_member_b"]);

    await expect(sessions.forget(CHANNEL, AGENT)).rejects.toThrow(/cannot delete ars_flow_member_a/);

    
    expect(deleted).toEqual([first.sessionId]);
    
    expect((await sessions.get(CHANNEL, AGENT))!.retired).toEqual(["ars_flow_member_a", "ars_flow_member_b"]);

    
    const twice = (await sessions.forget(CHANNEL, AGENT))!;
    const retried = deleted.slice(1);
    expect(retried).toEqual([first.sessionId, memberSessionId(CHANNEL, AGENT, 2), "ars_flow_member_a", "ars_flow_member_b"]);
    expect(new Set(retried).size).toBe(retried.length);
    expect(twice.retired).toEqual([]);
  });

  it("deletes every epoch the member ever ran, including ids retired no longer lists", async () => {
    const { ledger, repo, sessions, deleted } = harness();
    
    await seed(ledger, repo, ["ars_flow_member_earlier"], 5);

    const next = (await sessions.forget(CHANNEL, AGENT))!;

    
    expect(deleted).toEqual([
      memberSessionId(CHANNEL, AGENT, 1),
      memberSessionId(CHANNEL, AGENT, 2),
      memberSessionId(CHANNEL, AGENT, 3),
      memberSessionId(CHANNEL, AGENT, 4),
      memberSessionId(CHANNEL, AGENT, 5),
      "ars_flow_member_earlier",
    ]);
    
    expect(new Set(deleted).size).toBe(deleted.length);
    expect(next.retired).toEqual([]);
  });

  it("deletes nothing when a competing rotation already advanced the record", async () => {
    const { ledger, repo, sessions, deleted } = harness();
    const first = await seed(ledger, repo);
    
    
    const competing: FlowMemberSessionRecord = {
      ...first,
      epoch: 3,
      sessionId: memberSessionId(CHANNEL, AGENT, 3),
      created: false,
      turns: 0,
      retired: ["ars_flow_member_earlier", first.sessionId, memberSessionId(CHANNEL, AGENT, 2)],
    };
    
    const putMeta = ledger.putMeta.bind(ledger);
    let raced = false;
    ledger.putMeta = (async (channelId: string, key: string, value: unknown, expectedVersion: number) => {
      if (!raced) {
        raced = true;
        await repo.mutate<FlowMemberSessionRecord>(channelId, key, () => competing);
      }
      return putMeta(channelId, key, value, expectedVersion);
    }) as typeof ledger.putMeta;

    const stored = (await sessions.forget(CHANNEL, AGENT))!;

    
    expect(deleted).toEqual([]);
    
    expect((await sessions.get(CHANNEL, AGENT))!.retired).toEqual(competing.retired);
    
    expect(stored.epoch).toBe(3);
    expect(stored.sessionId).toBe(competing.sessionId);
    expect(stored.retired).toEqual(competing.retired);
  });

  it("leaves a later rotation's retired alone when it takes the record mid-clear", async () => {
    
    
    let takeover: (() => Promise<void>) | undefined;
    const { ledger, repo, sessions, deleted } = harness(async (sessionId) => {
      
      if (sessionId !== "ars_flow_member_earlier" || !takeover) return;
      const rotate = takeover;
      takeover = undefined;
      await rotate();
    });
    const first = await seed(ledger, repo);
    const later: FlowMemberSessionRecord = {
      agentId: AGENT,
      sessionId: memberSessionId(CHANNEL, AGENT, 3),
      epoch: 3,
      fingerprint: "fp",
      created: false,
      turns: 0,
      retired: ["ars_flow_member_later_a", "ars_flow_member_later_b"],
    };
    takeover = async () => {
      await repo.mutate<FlowMemberSessionRecord>(CHANNEL, memberSessionKey(AGENT), () => later);
    };

    const stored = (await sessions.forget(CHANNEL, AGENT))!;

    
    expect(deleted).toEqual([first.sessionId, "ars_flow_member_earlier"]);
    
    const persisted = (await sessions.get(CHANNEL, AGENT))!;
    expect(persisted.epoch).toBe(3);
    expect(persisted.sessionId).toBe(later.sessionId);
    expect(persisted.retired).toEqual(later.retired);
    
    expect(stored.epoch).toBe(3);
    expect(stored.sessionId).toBe(later.sessionId);
    expect(stored.retired).toEqual(later.retired);
    
    expect(stored).toEqual(persisted);
    expect(stored.handover).toBeUndefined();
    expect(first.handover).toBeDefined();
  });

  it("deletes nothing when another rotation won the race for the same member", async () => {
    const { ledger, repo, sessions, deleted } = harness();
    const first = await seed(ledger, repo);
    
    
    const winner: FlowMemberSessionRecord = {
      ...first,
      sessionId: memberSessionId(CHANNEL, AGENT, 3),
      epoch: 3,
      created: false,
      turns: 0,
      retired: [...first.retired],
      handover: { epoch: 3, previousSessionId: first.sessionId, reason: "cleared", text: "另一处已清空", at: "2026-11-26T00:00:00.000Z" },
    };

    
    
    
    const mutate = repo.mutate.bind(repo);
    let hijacked = false;
    repo.mutate = (async <T>(channelId: string, key: string, apply: (current: T | null) => T | undefined) => {
      if (!hijacked && key === memberSessionKey(AGENT)) {
        hijacked = true;
        await mutate<FlowMemberSessionRecord>(channelId, key, () => winner);
      }
      return mutate<T>(channelId, key, apply);
    }) as typeof repo.mutate;

    const result = await sessions.forget(CHANNEL, AGENT);

    
    expect(hijacked).toBe(true);
    
    
    expect(deleted).toEqual([]);
    
    expect(result!.sessionId).toBe(winner.sessionId);
    expect(result!.epoch).toBe(3);
    expect(result!.sessionId).not.toBe(memberSessionId(CHANNEL, AGENT, 2));
    
    expect((await sessions.get(CHANNEL, AGENT))!.retired).toEqual(["ars_flow_member_earlier"]);
  });

  it("answers null when the member never had a session", async () => {
    const { ledger, sessions, deleted } = harness();
    await ledger.createChannel({
      channel: { id: CHANNEL, projectId: "p1", kind: "direct", name: "阿澈", memberCap: 2 },
      members: [{ agentId: AGENT, name: "阿澈", role: "前端", hue: 10, joinedSeq: 0 }],
    });

    expect(await sessions.forget(CHANNEL, AGENT)).toBeNull();
    expect(deleted).toEqual([]);
  });
});
