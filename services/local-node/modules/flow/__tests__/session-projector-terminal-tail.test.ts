





import { describe, expect, it, vi } from "vitest";
import type { FlowCard, FlowLiveEvent } from "../../../../../packages/contracts/flow.js";
import type { FlowRuntimePort, FlowSessionSnapshot, FlowTerminalTail } from "../delivery-adapter.js";
import { FlowSignalBus } from "../flow-signals.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FLOW_TERMINAL_TAIL_LINES, FlowSessionProjector, terminalCardId } from "../session-projector.js";
import { FlowThreadRepository, type FlowThreadRecord } from "../thread-repository.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

const CHANNEL = "ch_1";
const THREAD = "t1";
const SESSION = "s_t1";
const TERMINAL = "tu_1";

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

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: TERMINAL,
    terminalId: "pty_1",
    title: "ops@web-01",
    subtitle: "ssh · 10.0.8.12",
    transport: "ssh" as const,
    state: "live",
    leaseOwner: "agent" as const,
    ...overrides,
  };
}

async function harness(
  terminals: Array<Record<string, unknown>>,
  tail: FlowTerminalTail | null,
) {
  const ledger = new MemoryFlowLedger();
  await ledger.createChannel({
    channel: { id: CHANNEL, projectId: "p1", kind: "container", name: "排障群", memberCap: 8 },
    members: [],
  });
  const signals = new FlowSignalBus();
  const live: FlowLiveEvent[] = [];
  signals.onLive((event) => live.push(event));
  const repo = new FlowThreadRepository({ ledger, signals });
  await repo.createThread(CHANNEL, record());
  const runtime: FlowRuntimePort = new FakeFlowRuntime();
  let current = terminals;
  runtime.readTerminals = async () => current as never;
  const readTerminalTail = vi.fn(async () => tail);
  runtime.readTerminalTail = readTerminalTail;
  const projector = new FlowSessionProjector({ repo, runtime, signals });
  const run = () => projector.project({ channelId: CHANNEL, record: record(), session, mailbox, gateFull: false });
  await run();
  const card = async (): Promise<FlowCard | undefined> =>
    (await repo.getCard(CHANNEL, terminalCardId(THREAD, TERMINAL)))?.card;
  return {
    ledger,
    repo,
    projector,
    live,
    readTerminalTail,
    run,
    card,
    replace: (next: Array<Record<string, unknown>>) => {
      current = next;
    },
  };
}

describe("terminal cards follow the session", () => {
  it("bumps the card when the pending form or the last command changes", async () => {
    const scenario = await harness([snapshot()], null);
    const first = (await scenario.card())!;
    scenario.replace([
      snapshot({
        pendingKind: "credential",
        lastCommand: { command: "ls", exitCode: 0, durationMs: 3 },
      }),
    ]);
    await scenario.run();
    const next = (await scenario.card())!;
    expect(next.revision).toBe(first.revision + 1);
    expect(next.data).toMatchObject({
      pendingKind: "credential",
      lastCommand: { command: "ls", exitCode: 0, durationMs: 3 },
    });
    
    await scenario.run();
    expect((await scenario.card())!.revision).toBe(next.revision);
  });
});

describe("terminal output stays on the live channel (§5.7)", () => {
  it("carries lines, cursor and truncated in a terminal.tail event", async () => {
    const tail = { lines: ["$ ls", "README.md"], cursor: 7, truncated: false };
    const { live, projector } = await harness([snapshot()], tail);
    const event = live.find((item) => item.type === "terminal.tail");
    expect(event).toMatchObject({
      type: "terminal.tail",
      channelId: CHANNEL,
      cardId: terminalCardId(THREAD, TERMINAL),
      lines: ["$ ls", "README.md"],
      cursor: 7,
      truncated: false,
    });
    
    expect(projector.liveValues(CHANNEL).find((item) => item.type === "terminal.tail")).toBeTruthy();
  });

  it("keeps every effect of that output out of the ledger", async () => {
    const tail = { lines: ["$ cat .env", "TOKEN=never-persisted"], cursor: 9, truncated: true };
    const { ledger, repo, card } = await harness([snapshot()], tail);
    const events = await repo.ledger.read({ channelId: CHANNEL, limit: 200 });
    const cards = await ledger.listMeta<{ card: FlowCard }>(CHANNEL, "card:");
    const written = JSON.stringify({ events: events.events, cards: cards.map((row) => row.value) });
    expect(written).not.toContain("never-persisted");
    expect(written).not.toContain("lines");
    
    expect(Object.keys((await card())!.data)).not.toContain("lines");
  });

  it("reads forward from the last cursor instead of replaying frames", async () => {
    const { readTerminalTail, run } = await harness([snapshot()], { lines: ["a"], cursor: 3, truncated: false });
    expect(readTerminalTail).toHaveBeenCalledWith(SESSION, "p1", TERMINAL, undefined);
    await run();
    expect(readTerminalTail).toHaveBeenLastCalledWith(SESSION, "p1", TERMINAL, 3);
  });

  it("emits nothing when the host has no new lines", async () => {
    const { live } = await harness([snapshot()], { lines: [], cursor: 4, truncated: false });
    expect(live.some((item) => item.type === "terminal.tail")).toBe(false);
  });

  it("bounds one frame and marks what it dropped", async () => {
    const signals = new FlowSignalBus();
    const seen: FlowLiveEvent[] = [];
    signals.onLive((event) => seen.push(event));
    
    const projector = new FlowSessionProjector({ repo: {} as never, runtime: new FakeFlowRuntime(), signals });
    projector.emitTerminalTail(CHANNEL, "terminal:t1:tu_1", {
      lines: Array.from({ length: FLOW_TERMINAL_TAIL_LINES + 5 }, (_, index) => `line ${index}`),
      cursor: 500,
      truncated: false,
    });
    const [event] = seen;
    if (event?.type !== "terminal.tail") throw new Error("expected a terminal.tail event");
    expect(event.lines).toHaveLength(FLOW_TERMINAL_TAIL_LINES);
    expect(event.lines.at(-1)).toBe(`line ${FLOW_TERMINAL_TAIL_LINES + 4}`);
    expect(event).toMatchObject({ cursor: 500, truncated: true });
  });
});
