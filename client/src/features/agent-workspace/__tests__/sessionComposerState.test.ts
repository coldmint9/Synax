import { describe, expect, it } from "vitest";
import type {
  AgentSession,
  PermissionDecision,
} from "../../../adapters/transport/agentRuntime";
import {
  canEnqueueSessionInput,
  isSessionComposerLocked,
  isSessionResumable,
  patchAgentSession,
  sessionHasPendingPermissions,
} from "../sessionComposerState";

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "sess-1",
    projectId: "proj-1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title: null,
    prompt: "hello",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "",
    updatedAt: "",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    model: null,
    ...overrides,
  };
}

function makePermission(
  overrides: Partial<PermissionDecision> = {},
): PermissionDecision {
  return {
    id: "perm-1",
    sessionId: "sess-1",
    runId: "run-1",
    stepId: "step-1",
    toolCallId: "tool-1",
    coarseCategory: "write",
    internalGate: "write",
    action: "ask",
    reason: "needs approval",
    patterns: [],
    userReply: null,
    createdAt: "",
    resolvedAt: null,
    resumeToken: null,
    metadata: {},
    ...overrides,
  };
}

describe("sessionComposerState", () => {
  it("retains workspace identity and compaction state on partial metadata events", () => {
    const session = makeSession({ sessionMetadata: {
      source: "session-page", mode: "chat",
      contextCompaction: { id: "cmp", status: "running", startedAt: "", requestId: null },
    } });
    const patched = patchAgentSession(session, { sessionMetadata: { advertisedCapabilities: { owner: session.id } } });
    expect(patched.sessionMetadata).toMatchObject({ source: "session-page", mode: "chat", contextCompaction: { status: "running" } });
    expect(patchAgentSession(patched, { sessionMetadata: { contextCompaction: null } }).sessionMetadata?.contextCompaction).toBeNull();
  });
  it("locks while submitting", () => {
    expect(isSessionComposerLocked(makeSession(), { submitting: true })).toBe(
      true,
    );
  });

  it("locks running sessions with an active run", () => {
    expect(
      isSessionComposerLocked(
        makeSession({
          status: "running",
          activeRunId: "run-1",
        }),
      ),
    ).toBe(true);
  });

  it("unlocks completed sessions", () => {
    expect(isSessionComposerLocked(makeSession({ status: "completed" }))).toBe(
      false,
    );
  });

  it("unlocks running sessions without activeRunId", () => {
    expect(
      isSessionComposerLocked(
        makeSession({ status: "running", activeRunId: null }),
      ),
    ).toBe(false);
  });

  it("locks waiting_permission only when pending approvals exist", () => {
    const session = makeSession({
      status: "waiting_permission",
      activeRunId: "run-1",
    });
    expect(
      isSessionComposerLocked(session, { hasPendingPermissions: false }),
    ).toBe(false);
    expect(
      isSessionComposerLocked(session, { hasPendingPermissions: true }),
    ).toBe(true);
  });

  it("allows enqueue while running or waiting permission", () => {
    expect(
      canEnqueueSessionInput(
        makeSession({ status: "running", activeRunId: "run-1" }),
      ),
    ).toBe(true);
    expect(
      canEnqueueSessionInput(
        makeSession({ status: "waiting_permission", activeRunId: "run-1" }),
      ),
    ).toBe(true);
    expect(canEnqueueSessionInput(makeSession({ status: "completed" }))).toBe(
      false,
    );
    expect(canEnqueueSessionInput(undefined)).toBe(false);
  });

  it("patches session fields locally", () => {
    const session = makeSession({ status: "running", activeRunId: "run-1" });
    expect(
      patchAgentSession(session, { status: "completed", activeRunId: null }),
    ).toMatchObject({
      status: "completed",
      activeRunId: null,
    });
  });

  it.each([
    ["waiting_permission", "waiting_permission"],
    ["failed", "failed"],
    ["interrupted", "interrupted"],
  ] as const)("projects Synax %s patches as %s", (status, expected) => {
    expect(patchAgentSession(makeSession(), { status }).status).toBe(expected);
  });

  it("offers retry for failures and unexpected interruptions", () => {
    expect(isSessionResumable(makeSession({ status: "interrupted" }))).toBe(true);
    
    expect(isSessionResumable(makeSession({ status: "failed" }))).toBe(true);
    expect(isSessionResumable(makeSession({ status: "completed" }))).toBe(false);
    expect(
      isSessionResumable(makeSession({ status: "running", activeRunId: "run-1" })),
    ).toBe(false);
  });

  it("keeps a worker interruption visible and resumable after a live patch", () => {
    const reason = "Agent session worker exited (code 0, signal null).";
    const session = patchAgentSession(
      makeSession({ status: "running", activeRunId: "run-1" }),
      { status: "interrupted", activeRunId: null, blockedReason: reason },
    );
    expect(session).toMatchObject({ status: "interrupted", blockedReason: reason });
    expect(isSessionComposerLocked(session)).toBe(false);
    expect(isSessionResumable(session)).toBe(true);
  });

  it("normalizes the retired legacy blocked patch for every profile", () => {
    const legacyPatch = { status: "blocked" } as unknown as Partial<AgentSession>;
    expect(
      patchAgentSession(makeSession({ profileId: "explorer" }), legacyPatch)
        .status,
    ).toBe("completed");
  });

  it("normalizes a legacy pause to a stopped run for every profile", () => {
    const legacy = { status: "paused" } as unknown as Partial<AgentSession>;
    for (const profileId of ["synax", "explorer"]) {
      expect(patchAgentSession(makeSession({ profileId }), legacy)).toMatchObject({
        status: "interrupted", activeRunId: null, pendingResumeToken: null,
      });
    }
  });

  it("returns to normal send after a user stop", () => {
    const stopped = makeSession({ status: "interrupted", sessionMetadata: {
      manualStop: { at: "2026-12-07T00:00:00Z", reason: "Stopped by user." },
    } });
    expect(isSessionComposerLocked(stopped)).toBe(false);
    expect(isSessionResumable(stopped)).toBe(false);
  });

  it("detects pending permissions only for the selected session", () => {
    const permissions = [makePermission()];
    expect(sessionHasPendingPermissions("sess-1", "sess-1", permissions)).toBe(
      true,
    );
    expect(sessionHasPendingPermissions("sess-1", "sess-2", permissions)).toBe(
      false,
    );
    expect(
      sessionHasPendingPermissions("sess-1", "sess-1", [
        makePermission({ action: "allow", resolvedAt: "2026-01-01T00:00:00Z" }),
      ]),
    ).toBe(false);
  });

  it("holds the composer while a manual compaction owns the session", () => {
    const compacting = makeSession({
      sessionMetadata: {
        contextCompaction: { id: "cmp", status: "running", startedAt: "", requestId: null },
      },
    });
    expect(isSessionComposerLocked(compacting)).toBe(true);
    expect(canEnqueueSessionInput(compacting)).toBe(false);
  });

  it("releases the composer as soon as the bar settles", () => {
    for (const status of ["completed", "failed"] as const) {
      const settled = makeSession({
        sessionMetadata: {
          contextCompaction: { id: "cmp", status, error: "summary failed" },
        },
      });
      expect(isSessionComposerLocked(settled)).toBe(false);
      expect(canEnqueueSessionInput(settled)).toBe(false);
    }
    expect(isSessionComposerLocked(makeSession())).toBe(false);
  });
});
