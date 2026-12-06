import { beforeEach, describe, expect, it } from "vitest";
import type { FlowCard } from "../../../../../packages/contracts/flow.js";
import type { FlowRuntimePort, FlowSessionSnapshot } from "../delivery-adapter.js";
import { FlowSignalBus } from "../flow-signals.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowSessionProjector, terminalCardId } from "../session-projector.js";
import { FlowThreadRepository, type FlowThreadRecord } from "../thread-repository.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

const CHANNEL = "ch_1";
const THREAD = "t1";
const SESSION = "s_t1";

function record(): FlowThreadRecord {
  return {
    publishedRevision: 1,
    projectId: "p1",
    profileId: "synax",
    prompt: "跑一下部署",
    sessionCreated: true,
    appliedKeys: [],
    view: {
      id: THREAD,
      channelId: CHANNEL,
      projectId: "p1",
      ownerAgentId: "a1",
      rootSessionId: SESSION,
      title: "部署",
      brief: "部署",
      status: "running",
      revision: 1,
      createdAt: "2026-11-25T00:00:00.000Z",
      updatedAt: "2026-11-25T00:00:00.000Z",
    },
  };
}

const session = { sessionId: SESSION, status: "running" } as unknown as FlowSessionSnapshot;
const mailbox = { channelId: CHANNEL, threadId: THREAD, entries: [], deliveredThrough: 0 } as never;

function terminal(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: "tu_1",
    terminalId: "pty_1",
    title: "ops@web-01",
    subtitle: "ssh · 10.0.8.12",
    transport: "ssh" as const,
    state: "live",
    leaseOwner: "agent" as const,
    ...overrides,
  };
}

async function harness(terminals: Array<Record<string, unknown>>, next?: Array<Record<string, unknown>>) {
  const ledger = new MemoryFlowLedger();
  await ledger.createChannel({
    channel: { id: CHANNEL, projectId: "p1", kind: "container", name: "排障群", memberCap: 8 },
    members: [],
  });
  const signals = new FlowSignalBus();
  const repo = new FlowThreadRepository({ ledger, signals });
  await repo.createThread(CHANNEL, record());
  const runtime: FlowRuntimePort = new FakeFlowRuntime();
  let current = terminals;
  runtime.readTerminals = async () => current as never;
  const projector = new FlowSessionProjector({ repo, runtime, signals });
  const run = () => projector.project({ channelId: CHANNEL, record: record(), session, mailbox, gateFull: false });
  const card = async (): Promise<FlowCard | undefined> => (await repo.getCard(CHANNEL, terminalCardId(THREAD, "tu_1")))?.card;
  await run();
  return { ledger, repo, run, card, replace: (next2: Array<Record<string, unknown>>) => { current = next2; }, next };
}

describe("terminal cards in a flow thread (§5.7)", () => {
  beforeEach(() => {
    
  });

  it("posts one card per terminal the thread's session owns", async () => {
    const { card } = await harness([terminal()]);
    const posted = await card();
    expect(posted?.kind).toBe("terminal");
    expect(posted?.state).toBe("open");
    expect(posted?.data).toEqual({
      projectId: "p1",
      sessionId: "tu_1",
      terminalId: "pty_1",
      title: "ops@web-01",
      subtitle: "ssh · 10.0.8.12",
      transport: "ssh",
      state: "live",
      leaseOwner: "agent",
    });
  });

  it("keeps output out of the ledger: the card carries state, never frames", async () => {
    const { card, repo } = await harness([terminal({ lastCommand: { command: "ls", exitCode: 0, durationMs: 12 } })]);
    const posted = await card();
    const serialized = JSON.stringify(posted?.data);
    expect(serialized).toContain("ls");
    expect(serialized).not.toContain("lines");
    expect(serialized).not.toContain("output");
    
    const events = await repo.ledger.read({ channelId: CHANNEL, limit: 200 });
    expect(JSON.stringify(events.events)).not.toContain("output");
  });

  it("follows the lease: a human driving is stated on the persisted card", async () => {
    const scenario = await harness([terminal()]);
    scenario.replace([terminal({ leaseOwner: "human" })]);
    await scenario.run();
    expect((await scenario.card())?.data).toMatchObject({ leaseOwner: "human" });
  });

  it("resolves a card when its terminal ends, and again when the host forgets it", async () => {
    const ending = await harness([terminal()]);
    ending.replace([terminal({ state: "exited" })]);
    await ending.run();
    expect(await ending.card()).toMatchObject({ state: "resolved", resolution: "exited" });

    const gone = await harness([terminal()]);
    gone.replace([]);
    await gone.run();
    expect(await gone.card()).toMatchObject({ state: "resolved" });
  });

  it("does nothing when the runtime port cannot read terminals", async () => {
    const ledger = new MemoryFlowLedger();
    await ledger.createChannel({
      channel: { id: CHANNEL, projectId: "p1", kind: "container", name: "排障群", memberCap: 8 },
      members: [],
    });
    const signals = new FlowSignalBus();
    const repo = new FlowThreadRepository({ ledger, signals });
    await repo.createThread(CHANNEL, record());
    const projector = new FlowSessionProjector({ repo, runtime: new FakeFlowRuntime(), signals });
    await projector.project({ channelId: CHANNEL, record: record(), session, mailbox, gateFull: false });
    expect(await repo.getCard(CHANNEL, terminalCardId(THREAD, "tu_1"))).toBeNull();
  });
});
