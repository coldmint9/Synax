





import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowCard, FlowCardActionRequest } from "../../../../../packages/contracts/flow.js";
import { FlowActionError, FlowCardActionService } from "../card-action-service.js";
import type { FlowDecisionApplier } from "../flow-ports.js";
import { FlowSignalBus } from "../flow-signals.js";
import type { FlowMailboxService } from "../mailbox-service.js";
import type { FlowMergePort } from "../merge-changes.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import type { FlowReconciler } from "../reconciler.js";
import { FlowThreadRepository, type FlowThreadRecord } from "../thread-repository.js";
import { FlowTerminalHostError, type FlowTerminalHostPort } from "../terminal-host-client.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

const CH = "ch1";
const THREAD = "t1";
const OWNER_SESSION = "session-1";
const TERMINAL = "tu_1";
const CARD = `terminal:${THREAD}:${TERMINAL}`;
const AT = "2026-11-25T00:00:00.000Z";

let ledger: MemoryFlowLedger;
let repo: FlowThreadRepository;
let service: FlowCardActionService;
let host: { lease: ReturnType<typeof vi.fn>; answerSecret: ReturnType<typeof vi.fn> };

const threadRecord: FlowThreadRecord = {
  view: {
    id: THREAD,
    channelId: CH,
    projectId: "p1",
    ownerAgentId: "a1",
    rootSessionId: OWNER_SESSION,
    title: "排查上线库",
    brief: "连上生产库查一下",
    status: "running",
    revision: 1,
    createdAt: AT,
    updatedAt: AT,
  },
  publishedRevision: 1,
  projectId: "p1",
  profileId: "default",
  prompt: "连上生产库查一下",
  sessionCreated: true,
  appliedKeys: [],
};

function terminalCard(): Omit<FlowCard, "revision"> {
  return {
    cardId: CARD,
    kind: "terminal",
    threadId: THREAD,
    sourceId: TERMINAL,
    state: "open",
    data: {
      projectId: "p1",
      sessionId: TERMINAL,
      terminalId: "pty_1",
      title: "ops@web-01",
      subtitle: "ssh · 10.0.8.12",
      transport: "ssh",
      state: "live",
      leaseOwner: "agent",
      pendingKind: "credential",
    },
  };
}

function approvalCard(): Omit<FlowCard, "revision"> {
  return {
    cardId: `approval:${THREAD}:perm-1`,
    kind: "approval",
    threadId: THREAD,
    sourceId: "perm-1",
    state: "open",
    data: { why: "run deploy", interactionId: "perm-1" },
  };
}

const request = (over: Partial<FlowCardActionRequest> = {}): FlowCardActionRequest => ({
  action: "takeover",
  expectedRevision: 1,
  actionId: `act-${Math.random().toString(36).slice(2, 10)}`,
  ...over,
});

const card = async (cardId = CARD): Promise<FlowCard> => (await repo.getCard(CH, cardId))!.card;

beforeEach(async () => {
  ledger = new MemoryFlowLedger(() => AT);
  repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
  host = { lease: vi.fn(async () => undefined), answerSecret: vi.fn(async () => undefined) };
  service = new FlowCardActionService({
    repo,
    runtime: new FakeFlowRuntime(),
    mailbox: { retry: vi.fn(async () => true) } as unknown as FlowMailboxService,
    reconciler: { reconcileThread: vi.fn(async () => undefined) } as unknown as FlowReconciler,
    applier: { apply: vi.fn(async () => undefined) } as unknown as FlowDecisionApplier,
    merge: { mergeSessionChanges: vi.fn() } as unknown as FlowMergePort,
    terminal: host as unknown as FlowTerminalHostPort,
  });
  await ledger.createChannel({
    channel: { id: CH, projectId: "p1", kind: "container", name: "群", memberCap: 8 },
    members: [],
  });
  await repo.createThread(CH, threadRecord);
  await repo.upsertCard(CH, terminalCard());
  await repo.upsertCard(CH, approvalCard());
});

describe("terminal card actions", () => {
  it("accepts takeover, handback and reply-secret, and nothing else", async () => {
    await expect(service.handle(CH, CARD, request({ action: "takeover" }))).resolves.toBeTruthy();
    await expect(service.handle(CH, CARD, request({ action: "handback" }))).resolves.toBeTruthy();
    await expect(
      service.handle(CH, CARD, request({ action: "reply-secret", secret: { formId: "f1", ivB64: "iv", ctB64: "ct" } })),
    ).resolves.toBeTruthy();
    
    await expect(service.handle(CH, CARD, request({ action: "allow" }))).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });

  it("leaves the other cards' actions exactly as they were", async () => {
    await expect(service.handle(CH, `approval:${THREAD}:perm-1`, request({ action: "takeover" }))).rejects.toMatchObject({
      code: "VALIDATION",
    });
    expect(await card(`approval:${THREAD}:perm-1`)).toMatchObject({ state: "open" });
  });

  it("forwards takeover as a lease take by the thread's session", async () => {
    const response = await service.handle(CH, CARD, request({ action: "takeover" }));
    expect(host.lease).toHaveBeenCalledWith(TERMINAL, "take", OWNER_SESSION);
    expect(host.answerSecret).not.toHaveBeenCalled();
    
    
    expect(response.card).toMatchObject({ state: "open", kind: "terminal" });
    expect(await card()).toMatchObject({ state: "open" });
  });

  it("forwards handback as a lease release", async () => {
    await service.handle(CH, CARD, request({ action: "handback" }));
    expect(host.lease).toHaveBeenCalledWith(TERMINAL, "release", OWNER_SESSION);
    expect(await card()).toMatchObject({ state: "open" });
  });

  it("forwards reply-secret as the sealed form answer", async () => {
    const secret = { formId: "form_1", ivB64: "aXY=", ctB64: "Y3Q=" };
    await service.handle(CH, CARD, request({ action: "reply-secret", secret }));
    expect(host.answerSecret).toHaveBeenCalledWith(TERMINAL, secret, OWNER_SESSION);
    expect(host.lease).not.toHaveBeenCalled();
    
    expect(JSON.stringify(secret)).not.toContain("password");
  });

  it("refuses a reply-secret without the sealed payload", async () => {
    await expect(service.handle(CH, CARD, request({ action: "reply-secret" }))).rejects.toMatchObject({
      code: "VALIDATION",
    });
    expect(host.answerSecret).not.toHaveBeenCalled();
  });

  it("states a host refusal instead of settling the card silently", async () => {
    host.lease.mockRejectedValue(new FlowTerminalHostError("Terminal session is gone.", "NOT_FOUND"));
    const failure = service.handle(CH, CARD, request({ action: "takeover" }));
    await expect(failure).rejects.toBeInstanceOf(FlowActionError);
    await expect(failure).rejects.toMatchObject({ code: "NOT_FOUND", message: "Terminal session is gone." });
    expect(await card()).toMatchObject({ state: "open" });
  });
});
