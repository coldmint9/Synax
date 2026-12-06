







import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowCard, FlowCardActionRequest } from "../../../../../packages/contracts/flow.js";
import { FlowActionError, FlowCardActionService } from "../card-action-service.js";
import type { FlowDecisionApplier } from "../flow-ports.js";
import { FlowSignalBus } from "../flow-signals.js";
import type { FlowMailboxService } from "../mailbox-service.js";
import { FlowMergeRefusal, type FlowMergePort } from "../merge-changes.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import type { FlowReconciler } from "../reconciler.js";
import { FlowThreadRepository, type FlowThreadRecord } from "../thread-repository.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

const CH = "ch1";
const THREAD = "t1";
const CARD = "card-merge";
const AT = "2026-11-16T00:00:00.000Z";

let ledger: MemoryFlowLedger;
let repo: FlowThreadRepository;
let service: FlowCardActionService;
let merge: { mergeSessionChanges: ReturnType<typeof vi.fn> };

const threadRecord: FlowThreadRecord = {
  view: {
    id: THREAD,
    channelId: CH,
    projectId: "p1",
    ownerAgentId: "a1",
    rootSessionId: "session-1",
    title: "登录页改色",
    brief: "把登录按钮改成品牌色",
    status: "completed",
    revision: 1,
    createdAt: AT,
    updatedAt: AT,
  },
  publishedRevision: 1,
  projectId: "p1",
  profileId: "default",
  prompt: "把登录按钮改成品牌色",
  sessionCreated: true,
  appliedKeys: [],
};

function resultCard(files: Array<{ path: string; added: number; deleted: number }>): Omit<FlowCard, "revision"> {
  return {
    cardId: CARD,
    kind: "result",
    threadId: THREAD,
    state: "open",
    data: { title: "登录页改色", summary: "改完了", files },
  };
}

const request = (over: Partial<FlowCardActionRequest> = {}): FlowCardActionRequest => ({
  action: "merge",
  expectedRevision: 1,
  actionId: "act-1",
  ...over,
});

beforeEach(async () => {
  ledger = new MemoryFlowLedger(() => AT);
  repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
  merge = { mergeSessionChanges: vi.fn(async () => ({ commit: "abc1234", merged: true })) };
  service = new FlowCardActionService({
    repo,
    runtime: new FakeFlowRuntime(),
    mailbox: { retry: vi.fn(async () => true) } as unknown as FlowMailboxService,
    reconciler: { reconcileThread: vi.fn(async () => undefined) } as unknown as FlowReconciler,
    applier: { apply: vi.fn(async () => undefined) } as unknown as FlowDecisionApplier,
    merge: merge as unknown as FlowMergePort,
  });
  await ledger.createChannel({
    channel: { id: CH, projectId: "p1", kind: "container", name: "群", memberCap: 8 },
    members: [],
  });
  await repo.createThread(CH, threadRecord);
  await repo.upsertCard(CH, resultCard([{ path: "src/Login.tsx", added: 3, deleted: 1 }]));
});

const card = async (): Promise<FlowCard> => (await repo.getCard(CH, CARD))!.card;

describe("result card merge", () => {
  it("lands the card's files and resolves as merged", async () => {
    const response = await service.handle(CH, CARD, request());
    expect(merge.mergeSessionChanges).toHaveBeenCalledWith({
      sessionId: "session-1",
      projectId: "p1",
      paths: ["src/Login.tsx"],
    });
    expect(response.card.state).toBe("resolved");
    expect(response.card.resolution).toBe("merge");
    expect(response.duplicate).toBe(false);
  });

  it("still lands a committed result whose files list is empty", async () => {
    
    await repo.upsertCard(CH, resultCard([]));
    const before = await card();
    const response = await service.handle(CH, CARD, request({ expectedRevision: before.revision }));
    expect(merge.mergeSessionChanges).toHaveBeenCalledWith({
      sessionId: "session-1",
      projectId: "p1",
      paths: [],
    });
    expect(response.card.resolution).toBe("merge");
  });

  it("keeps the card open with a readable reason when nothing can be landed", async () => {
    await repo.upsertCard(CH, resultCard([]));
    merge.mergeSessionChanges.mockRejectedValueOnce(
      new FlowMergeRefusal(
        "Nothing to merge: this session's checkout has no changes left to land.",
        "VALIDATION",
      ),
    );
    const before = await card();
    await expect(
      service.handle(CH, CARD, request({ expectedRevision: before.revision })),
    ).rejects.toMatchObject({
      code: "VALIDATION",
      message: expect.stringContaining("no changes left to land"),
    });
    const after = await card();
    expect(after.state).toBe("open");
    expect(after.resolution).toBeUndefined();
  });

  it("keeps the card open with a readable reason when the merge conflicts", async () => {
    merge.mergeSessionChanges.mockRejectedValueOnce(
      new FlowMergeRefusal("Merging flow/login conflicts in src/Login.tsx. Nothing was merged.", "VALIDATION"),
    );
    const failure = await service.handle(CH, CARD, request()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FlowActionError);
    expect((failure as FlowActionError).code).toBe("VALIDATION");
    expect((failure as FlowActionError).message).toContain("src/Login.tsx");
    const after = await card();
    expect(after.state).toBe("open");
    expect(after.resolution).toBeUndefined();
  });

  it("merges once when the same actionId is replayed", async () => {
    await service.handle(CH, CARD, request({ actionId: "same" }));
    const replay = await service.handle(CH, CARD, request({ actionId: "same" }));
    expect(merge.mergeSessionChanges).toHaveBeenCalledTimes(1);
    expect(replay.duplicate).toBe(true);
    expect(replay.card.resolution).toBe("merge");
  });

  it("still refuses merge on a progress card", async () => {
    await repo.upsertCard(CH, {
      cardId: "card-progress",
      kind: "progress",
      threadId: THREAD,
      state: "open",
      data: { title: "登录页改色" },
    });
    await expect(
      service.handle(CH, "card-progress", request({ actionId: "act-progress" })),
    ).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringContaining("progress card") });
    expect(merge.mergeSessionChanges).not.toHaveBeenCalled();
  });
});
