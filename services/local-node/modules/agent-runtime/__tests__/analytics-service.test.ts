import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listSessionProjection: vi.fn(),
  sessionMaintenance: vi.fn(),
  sessionStatsAuthoritative: vi.fn(),
  sessionPatch: vi.fn(),
  sessionSummaryAuthoritative: vi.fn(),
  uiSnapshotAuthoritative: vi.fn(),
  readRetiredSessions: vi.fn(),
  readAllRetiredSessions: vi.fn(),
  persistRetiredSession: vi.fn(),
  resolveSessionContextLimit: vi.fn(),
  resetSessionContextLimitCache: vi.fn(),
}));

vi.mock("../sidecar/runtime-facade.js", () => ({
  runtimeFacade: mocks,
}));
vi.mock("../session-projection.js", () => ({
  projectSessionState: (value: unknown) => value,
}));
vi.mock("../analytics-retention.js", () => ({
  readRetiredSessions: mocks.readRetiredSessions,
  readAllRetiredSessions: mocks.readAllRetiredSessions,
  persistRetiredSession: mocks.persistRetiredSession,
}));
vi.mock("../session-context-limit.js", () => ({
  resolveSessionContextLimit: mocks.resolveSessionContextLimit,
  resetSessionContextLimitCache: mocks.resetSessionContextLimitCache,
}));

import {
  globalAnalytics,
  invalidateProjectAnalytics,
  needsSessionAnalyticsRemirror,
  projectAnalytics,
  refreshProviderContextLimits,
  refreshSessionContextLimit,
  retainAnalyticsBeforePurge,
  runAnalyticsBackfillPass,
  startAnalyticsBackfill,
  stopAnalyticsBackfill,
} from "../analytics-service.js";
import {
  RUNTIME_ANALYTICS_VERSION,
  emptySessionAnalytics,
  measuredContextUsageSnapshot,
} from "../analytics-projection.js";
import type { AgentSession } from "../contracts.js";

const now = "2026-10-22T10:00:00.000Z";

type TestSession = {
  id: string;
  projectId: string;
  parentSessionId: null;
  childSessionIds: string[];
  status: "completed";
  title: string;
  prompt: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string;
  sessionMetadata: Record<string, unknown>;
};

describe("analytics backfill", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.readRetiredSessions.mockResolvedValue([]);
    mocks.readAllRetiredSessions.mockResolvedValue(new Map());
    mocks.resolveSessionContextLimit.mockResolvedValue(null);
    invalidateProjectAnalytics();
  });

  const completeAnalytics = (steps: number) => ({
    version: RUNTIME_ANALYTICS_VERSION,
    updatedAt: now,
    steps,
    completedRuns: steps,
    completedRunSteps: steps,
    toolCalls: steps * 2,
    toolCounts: { read_file: steps * 2 },
    usage: {
      input: steps * 1000,
      output: steps * 200,
      reasoning: 0,
      cacheRead: steps * 400,
      cacheWrite: 0,
      total: steps * 1200,
      requests: steps,
      recorded: steps,
      missing: 0,
    },
    models: {
      "deepseek-v4-flash": {
        steps,
        input: steps * 1000,
        output: steps * 200,
        total: steps * 1200,
      },
    },
    durationMs: steps * 60_000,
    userInputCount: steps,
    lastUserInputId: null,
    lastStepId: `step-${steps}`,
    lastCompletedRunId: `run-${steps}`,
  });

  const retiredEntry = (sessionId: string) => ({
    sessionId,
    projectId: "project-retired",
    title: `Archived ${sessionId}`,
    sessionGroup: "功能需求",
    parentSessionId: null,
    status: "completed",
    createdAt: now,
    completedAt: now,
    updatedAt: now,
    retiredAt: now,
    retiredReason: "deleted" as const,
    analytics: completeAnalytics(1),
    contextUsage: null,
  });

  it("returns every workspace in one grouped view", async () => {
    mocks.listSessionProjection.mockResolvedValue(
      ["project-a", "project-b"].map((projectId, index) => ({
        id: `session-${projectId}`,
        projectId,
        parentSessionId: null,
        childSessionIds: [],
        status: "completed",
        title: projectId,
        prompt: projectId,
        createdAt: now,
        updatedAt: now,
        completedAt: now,
        sessionMetadata: { runtimeAnalytics: completeAnalytics(index + 2) },
      })),
    );

    const result = await globalAnalytics();

    expect(result.totals.sessions).toBe(2);
    expect(result.totals.steps).toBe(5);
    expect(result.totals.tokens.input).toBe(5000);
    expect(
      result.workspaces.map((workspace) => workspace.projectId).sort(),
    ).toEqual(["project-a", "project-b"]);
    
    expect(result.sessions.map((session) => session.projectId).sort()).toEqual([
      "project-a",
      "project-b",
    ]);
  });

  it("repairs partial Flow statistics and reports an unused epoch as idle", async () => {
    const flow = { role: "member", channelId: "channel-a" };
    const used = {
      id: "ars_flow_member_a_2",
      projectId: "flow-workspace",
      title: "Bot · Channel",
      status: "completed" as const,
      activeRunId: null as string | null,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
      sessionMetadata: {
        flow: { ...flow, epoch: 2 },
        runtimeAnalytics: { ...emptySessionAnalytics(), steps: 9 },
      },
    };
    const unused = {
      ...used,
      id: "ars_flow_member_a_1",
      status: "running" as const,
      completedAt: null,
      sessionMetadata: {
        flow: { ...flow, epoch: 1 },
        runtimeAnalytics: { ...emptySessionAnalytics(), mirroredActivity: "running" },
      },
    };
    const sessions = [used, unused];
    mocks.listSessionProjection.mockImplementation(async () => structuredClone(sessions));
    mocks.sessionStatsAuthoritative.mockImplementation(async (id: string) =>
      id === used.id ? {
        roundCount: 14,
        completedRunCount: 3,
        toolCallCount: 18,
        toolBreakdown: { flow_post: 4 },
        modelBreakdown: { claude: { steps: 14, input: 800, output: 100 } },
        usage: { self: { input: 800, output: 100, total: 900, cacheInputMatched: 0, cacheReadMatched: 0 } },
        coverage: { self: { requests: 14, recorded: 13, missing: 1, cacheMatched: 0 } },
        userInputCount: 3,
      } : {},
    );
    mocks.sessionPatch.mockImplementation(async (id: string, _requestId, patch) => {
      const session = sessions.find((row) => row.id === id)!;
      session.sessionMetadata = { ...session.sessionMetadata, ...patch.sessionMetadata };
    });

    const result = await globalAnalytics();

    expect(result.pendingBackfill).toBe(0);
    expect(result.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: unused.id, status: "idle", flowEpoch: 1 }),
      expect.objectContaining({ id: used.id, status: "completed", flowEpoch: 2, model: "claude", userInputCount: 3 }),
    ]));
    expect(result.totals).toMatchObject({
      sessions: 2, activeSessions: 0, steps: 14, toolCalls: 18, userInputs: 3,
      tokens: { input: 800, output: 100, total: 900 },
      cache: { ratio: null, recorded: 0, requests: 14 },
    });
    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledTimes(2);

    await projectAnalytics(used.projectId);
    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledTimes(2);
    unused.activeRunId = "new-run";
    invalidateProjectAnalytics();
    const active = await projectAnalytics(used.projectId);
    expect(active.totals.activeSessions).toBe(1);
    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledTimes(3);
  });

  it("keeps a workspace with only retained history in global totals", async () => {
    const retired = retiredEntry("last-session");
    mocks.listSessionProjection.mockResolvedValue([]);
    mocks.readAllRetiredSessions.mockResolvedValue(new Map([[retired.projectId, [retired]]]));
    mocks.readRetiredSessions.mockResolvedValue([retired]);

    const project = await projectAnalytics(retired.projectId);
    const global = await globalAnalytics();

    expect(global.totals).toEqual(project.totals);
    expect(global.totals.tokens.total).toBe(1200);
    expect(global.workspaces.map((workspace) => workspace.projectId)).toEqual([retired.projectId]);
    expect(global.sessions).toEqual([]);
  });

  it.each([false, true])("copies repaired counters before purging history (Flow=%s)", async (flow) => {
    const session = {
      id: `purged-${flow}`,
      projectId: "workspace",
      status: "completed",
      completedAt: now,
      sessionMetadata: { archivedAt: now, ...(flow && { flow: { channelId: "channel-b" } }) },
    } as unknown as AgentSession;
    mocks.sessionSummaryAuthoritative.mockImplementation(async () => structuredClone(session));
    mocks.sessionStatsAuthoritative.mockResolvedValue({ roundCount: 3, toolCallCount: 4 });
    mocks.sessionPatch.mockImplementation(async (_id, _requestId, patch) => {
      session.sessionMetadata = { ...session.sessionMetadata, ...patch.sessionMetadata };
    });

    await retainAnalyticsBeforePurge(session.id);

    expect(mocks.persistRetiredSession).toHaveBeenCalledWith(expect.objectContaining({
      id: session.id,
      sessionMetadata: expect.objectContaining({
        runtimeAnalytics: expect.objectContaining({ steps: 3, toolCalls: 4 }),
      }),
    }), "deleted");
  });

  it("stores the latest ordinary archive instead of the stale archive entry", async () => {
    const stale = retiredEntry("ordinary-archive");
    const repaired = { ...completeAnalytics(3), mirroredActivity: now };
    const session = {
      id: stale.sessionId, projectId: stale.projectId, status: "completed", completedAt: now,
      sessionMetadata: { archivedAt: now, runtimeAnalytics: repaired },
    } as unknown as AgentSession;
    mocks.sessionSummaryAuthoritative.mockResolvedValue(session);
    const persist = mocks.persistRetiredSession.mockImplementation(async (latest: AgentSession) => {
      expect(latest.sessionMetadata?.runtimeAnalytics).toEqual(repaired);
    });

    await retainAnalyticsBeforePurge(session.id);

    expect(persist).toHaveBeenCalledExactlyOnceWith(session, "deleted");
    expect(mocks.sessionStatsAuthoritative).not.toHaveBeenCalled();
  });

  it("keeps archived sessions in the totals and retains deleted ones from the ledger", async () => {
    const live: TestSession = {
      id: "live-session",
      projectId: "project-retired",
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: "Live session",
      prompt: "Live prompt",
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata: { runtimeAnalytics: completeAnalytics(2) },
    };
    const archived: TestSession = {
      ...live,
      id: "archived-session",
      title: "Archived session",
      sessionMetadata: {
        runtimeAnalytics: completeAnalytics(1),
        archivedAt: now,
      },
    };
    let projected: TestSession[] = [live, archived];
    mocks.listSessionProjection.mockImplementation(async () =>
      structuredClone(projected),
    );
    mocks.readRetiredSessions.mockResolvedValue([]);

    const before = await projectAnalytics("project-retired");
    expect(before.totals.sessions).toBe(2);
    expect(before.totals.archivedSessions).toBe(1);
    expect(before.totals.tokens.total).toBe(3 * 1200);
    expect(before.totals.toolCalls).toBe(6);
    expect(before.sessions.map((row) => row.id)).toEqual(["live-session"]);

    
    projected = [live];
    mocks.readRetiredSessions.mockResolvedValue([
      retiredEntry("archived-session"),
    ]);
    invalidateProjectAnalytics();
    const afterPurge = await projectAnalytics("project-retired");
    expect(afterPurge.totals.tokens).toEqual(before.totals.tokens);
    expect(afterPurge.totals.toolCalls).toBe(before.totals.toolCalls);
    expect(afterPurge.totals.durationMs).toBe(before.totals.durationMs);
    expect(afterPurge.totals.userInputs).toBe(before.totals.userInputs);
    expect(afterPurge.totals.steps).toBe(before.totals.steps);
    expect(afterPurge.totals.sessions).toBe(2);
    expect(afterPurge.totals.archivedSessions).toBe(0);
    expect(afterPurge.totals.deletedSessions).toBe(1);
    expect(afterPurge.groups.reduce((sum, group) => sum + group.sessions, 0)).toBe(2);
  });

  it("counts a session once when the ledger and a live record both know it", async () => {
    const archived: TestSession = {
      id: "archived-session",
      projectId: "project-retired",
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: "Archived session",
      prompt: "Archived prompt",
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata: {
        runtimeAnalytics: completeAnalytics(1),
        archivedAt: now,
      },
    };
    mocks.listSessionProjection.mockImplementation(async () =>
      structuredClone([archived]),
    );
    mocks.readRetiredSessions.mockResolvedValue([
      retiredEntry("archived-session"),
    ]);

    const result = await projectAnalytics("project-retired");
    expect(result.totals.sessions).toBe(1);
    expect(result.totals.archivedSessions).toBe(1);
    expect(result.totals.deletedSessions).toBe(0);
    expect(result.totals.tokens.total).toBe(1200);
  });

  it.each([true, false])("preserves concurrent metadata with measured context=%s", async (measured) => {
    const previousContext = measuredContextUsageSnapshot(null, 500, "existing-step", 10_000, now)!;
    const session: TestSession = {
      id: `legacy-backfill-session-${measured}`,
      projectId: `project-${measured}`,
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: "Legacy session",
      prompt: "Legacy prompt",
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata: {
        concurrentControl: { revision: 7 },
        runtimeAnalytics: { version: 1 },
        contextUsage: previousContext,
      },
    };
    const stats = {
      roundCount: 1,
      completedRunCount: 1,
      completedRunSteps: 1,
      toolCallCount: 0,
      toolBreakdown: {},
      modelBreakdown: {},
      usage: { self: { input: 900, output: 100 } },
      coverage: { self: { requests: 1, recorded: 1, missing: 0 } },
      contextComposition: { messages: 900, total: 900 },
      context: {
        requestId: "step-from-backfill",
        inputTokens: measured ? 900 : null,
      },
      contextLimit: 10_000,
      lastStepId: "step-from-backfill",
      lastCompletedRunId: "run-from-backfill",
    };
    mocks.listSessionProjection.mockImplementation(async () => [structuredClone(session)]);
    mocks.sessionStatsAuthoritative.mockResolvedValue(stats);
    
    mocks.uiSnapshotAuthoritative.mockImplementation(async () => ({ session: structuredClone(session) }));
    mocks.sessionPatch.mockImplementation(
      async (
        _sessionId: string,
        _requestId: string,
        patch: Record<string, unknown>,
      ) => {
        const metadata = patch.sessionMetadata as Record<string, unknown>;
        
        session.sessionMetadata.concurrentControl = { revision: 8 };
        session.sessionMetadata.newConcurrentKey = "keep";
        session.sessionMetadata = {
          ...session.sessionMetadata,
          ...metadata,
        };
        return session;
      },
    );

    const result = await projectAnalytics(session.projectId);

    expect(result.pendingBackfill).toBe(0);
    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledExactlyOnceWith(
      session.id,
      null,
      { tree: false },
    );
    expect(mocks.sessionPatch).toHaveBeenCalledOnce();
    const patch = mocks.sessionPatch.mock.calls[0][2] as {
      sessionMetadata: Record<string, unknown>;
    };
    expect(Object.keys(patch)).toEqual(["sessionMetadata"]);
    expect(Object.keys(patch.sessionMetadata).sort()).toEqual(
      measured ? ["contextUsage", "runtimeAnalytics"] : ["runtimeAnalytics"],
    );
    expect(patch.sessionMetadata.runtimeAnalytics).toMatchObject({
      version: RUNTIME_ANALYTICS_VERSION,
      steps: 1,
      completedRuns: 1,
    });
    if (measured) {
      expect(patch.sessionMetadata.contextUsage).toMatchObject({
        source: "provider",
        total: 900,
        stepId: "step-from-backfill",
      });
    } else {
      expect(patch.sessionMetadata).not.toHaveProperty("contextUsage");
      expect(session.sessionMetadata.contextUsage).toEqual(previousContext);
    }
    expect(result.sessions[0].context?.total).toBe(measured ? 900 : 500);
    expect(session.sessionMetadata.concurrentControl).toEqual({ revision: 8 });
    expect(session.sessionMetadata.newConcurrentKey).toBe("keep");
    expect(mocks.uiSnapshotAuthoritative).not.toHaveBeenCalled();
  });

  it("measures a legacy snapshot against the provider window instead of the fallback", async () => {
    const legacySnapshot = measuredContextUsageSnapshot(
      null,
      33_000,
      "step-legacy-window",
      200_000,
      now,
    )!;
    const session: TestSession = {
      id: "legacy-window-session",
      projectId: "project-legacy-window",
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: "Legacy window",
      prompt: "Legacy window",
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata: {
        runtimeAnalytics: completeAnalytics(1),
        contextUsage: legacySnapshot,
      },
    };
    mocks.listSessionProjection.mockImplementation(async () => [structuredClone(session)]);
    mocks.resolveSessionContextLimit.mockResolvedValue(1_000_000);
    mocks.sessionStatsAuthoritative.mockResolvedValue({
      usage: { self: { input: 37_700, output: 900 } },
      coverage: { self: { requests: 1, recorded: 1, missing: 0 } },
      contextComposition: { messages: 37_700, total: 37_700 },
      context: { requestId: "step-legacy-window", inputTokens: 37_700 },
      contextLimit: 1_000_000,
    });
    mocks.sessionPatch.mockResolvedValue({});

    await runAnalyticsBackfillPass();

    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledExactlyOnceWith(
      session.id,
      1_000_000,
      { tree: false },
    );
    const patch = mocks.sessionPatch.mock.calls[0][2] as {
      sessionMetadata: Record<string, unknown>;
    };
    expect(patch.sessionMetadata.contextLimit).toBe(1_000_000);
    expect(patch.sessionMetadata.contextUsage).toMatchObject({
      total: 37_700,
      limit: 1_000_000,
    });
  });

  it("repairs an early backfill after the session receives provider usage", async () => {
    const session = {
      id: "context-backfill-before-first-usage",
      projectId: "project-context-repair",
      parentSessionId: null,
      status: "running",
      activeRunId: "run-early" as string | null,
      createdAt: now,
      updatedAt: now,
      completedAt: null as string | null,
      sessionMetadata: {} as Record<string, unknown>,
    };
    mocks.listSessionProjection.mockImplementation(async () => [structuredClone(session)]);
    mocks.resolveSessionContextLimit.mockResolvedValue(1_000_000);
    mocks.sessionStatsAuthoritative.mockResolvedValue({ context: { inputTokens: null } });
    mocks.sessionPatch.mockImplementation(async (_, _requestId, patch) => {
      Object.assign(session.sessionMetadata, patch.sessionMetadata);
    });

    await runAnalyticsBackfillPass();
    expect(session.sessionMetadata.runtimeAnalytics).toMatchObject({ version: RUNTIME_ANALYTICS_VERSION });
    expect(session.sessionMetadata).not.toHaveProperty("contextUsage");
    await runAnalyticsBackfillPass();
    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledOnce();

    session.status = "completed";
    session.completedAt = "2026-10-22T10:00:08.000Z";
    session.activeRunId = null;
    mocks.sessionStatsAuthoritative.mockResolvedValue({
      context: { requestId: "first-measured-step", inputTokens: 31_500, measuredAt: session.completedAt },
      contextLimit: 1_000_000,
    });
    await runAnalyticsBackfillPass();

    expect(mocks.sessionPatch).toHaveBeenLastCalledWith(
      session.id,
      expect.any(String),
      { sessionMetadata: expect.objectContaining({
        contextUsage: expect.objectContaining({
          source: "provider", stepId: "first-measured-step", total: 31_500,
          limit: 1_000_000, measuredAt: session.completedAt,
        }),
        runtimeAnalytics: expect.objectContaining({
          version: RUNTIME_ANALYTICS_VERSION,
          mirroredActivity: session.completedAt,
        }),
      }) },
      { key: "contextUsage", value: null },
    );
  });

  it("keeps measured usage without rereading history when the provider has no window", async () => {
    const session = {
      id: "historical-window-session",
      projectId: "historical-window-project",
      status: "completed",
      completedAt: now,
      updatedAt: now,
      sessionMetadata: {
        runtimeAnalytics: completeAnalytics(1),
        contextUsage: measuredContextUsageSnapshot(null, 33_000, "step", 200_000, now),
      },
    };
    mocks.listSessionProjection.mockResolvedValue([session]);
    mocks.resolveSessionContextLimit.mockResolvedValue(null);

    await expect(runAnalyticsBackfillPass()).resolves.toBe(0);

    expect(mocks.sessionStatsAuthoritative).not.toHaveBeenCalled();
    expect(mocks.sessionPatch).not.toHaveBeenCalled();
  });

  it("re-mirrors one session when the configured window changes", async () => {
    const staleSnapshot = measuredContextUsageSnapshot(
      null,
      33_000,
      "step-stale-window",
      200_000,
      now,
    )!;
    const session: TestSession = {
      id: "changed-window-session",
      projectId: "project-changed-window",
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: "Changed window",
      prompt: "Changed window",
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata: {
        runtimeAnalytics: completeAnalytics(1),
        contextUsage: staleSnapshot,
        contextLimit: 200_000,
      },
    };
    mocks.resolveSessionContextLimit.mockResolvedValue(1_000_000);
    mocks.sessionStatsAuthoritative.mockResolvedValue({
      usage: { self: { input: 37_700, output: 900 } },
      coverage: { self: { requests: 1, recorded: 1, missing: 0 } },
      contextComposition: { messages: 37_700, total: 37_700 },
      context: { requestId: "step-stale-window", inputTokens: 37_700 },
      contextLimit: 1_000_000,
    });
    mocks.sessionPatch.mockResolvedValue({});

    await refreshSessionContextLimit(session as never);

    const patch = mocks.sessionPatch.mock.calls[0][2] as {
      sessionMetadata: Record<string, unknown>;
    };
    expect(patch.sessionMetadata.contextLimit).toBe(1_000_000);
    expect(patch.sessionMetadata.contextUsage).toMatchObject({
      total: 37_700,
      limit: 1_000_000,
    });
  });

  it("re-mirrors only the sessions whose provider window changed", async () => {
    const sessionOf = (
      id: string,
      sessionMetadata: Record<string, unknown>,
    ): TestSession => ({
      id,
      projectId: "project-provider-change",
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: id,
      prompt: id,
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata,
    });
    const stale = measuredContextUsageSnapshot(
      null,
      33_000,
      "step-provider-change",
      200_000,
      now,
    )!;
    const current = measuredContextUsageSnapshot(
      null,
      33_000,
      "step-provider-same",
      1_000_000,
      now,
    )!;
    mocks.listSessionProjection.mockImplementation(async () =>
      structuredClone([
        sessionOf("provider-changed", {
          runtimeAnalytics: completeAnalytics(1),
          contextUsage: stale,
          contextLimit: 200_000,
        }),
        sessionOf("provider-same", {
          runtimeAnalytics: completeAnalytics(1),
          contextUsage: current,
          contextLimit: 1_000_000,
        }),
        sessionOf("provider-unmeasured", { runtimeAnalytics: completeAnalytics(1) }),
      ]),
    );
    mocks.resolveSessionContextLimit.mockResolvedValue(1_000_000);
    mocks.sessionStatsAuthoritative.mockResolvedValue({
      usage: { self: { input: 33_000, output: 900 } },
      coverage: { self: { requests: 1, recorded: 1, missing: 0 } },
      contextComposition: { messages: 33_000, total: 33_000 },
      context: { requestId: "step-provider-change", inputTokens: 33_000 },
      contextLimit: 1_000_000,
    });
    mocks.sessionPatch.mockResolvedValue({});

    await expect(refreshProviderContextLimits()).resolves.toBe(1);

    
    expect(mocks.resetSessionContextLimitCache).toHaveBeenCalled();
    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledExactlyOnceWith(
      "provider-changed",
      1_000_000,
      { tree: false },
    );
    expect(mocks.sessionPatch).toHaveBeenCalledOnce();
    const patch = mocks.sessionPatch.mock.calls[0][2] as {
      sessionMetadata: Record<string, unknown>;
    };
    expect(patch.sessionMetadata.contextUsage).toMatchObject({
      limit: 1_000_000,
    });
  });

  it("keeps the session untouched when the window refresh cannot read stats", async () => {
    mocks.sessionStatsAuthoritative.mockRejectedValue(new Error("unavailable"));

    await expect(
      refreshSessionContextLimit({
        id: "unreadable-window-session",
        projectId: "project-changed-window",
        sessionMetadata: null,
      } as never),
    ).resolves.toBeUndefined();
    expect(mocks.sessionPatch).not.toHaveBeenCalled();
  });

  it("mirrors legacy sessions without anyone opening the analytics page", async () => {
    const session = (id: string, projectId: string): TestSession => ({
      id,
      projectId,
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: "Legacy session",
      prompt: "Legacy prompt",
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata: { runtimeAnalytics: { version: 1 } },
    });
    const sessions = [session("legacy-a", "project-a"), session("legacy-b", "project-b")];
    mocks.listSessionProjection.mockImplementation(async () =>
      structuredClone(sessions),
    );
    mocks.sessionStatsAuthoritative.mockResolvedValue({
      roundCount: 1,
      completedRunCount: 1,
      completedRunSteps: 1,
      usage: { self: { input: 10, output: 5 } },
      coverage: { self: { requests: 1, recorded: 1, missing: 0 } },
    });
    mocks.sessionPatch.mockResolvedValue({});

    await expect(runAnalyticsBackfillPass()).resolves.toBe(0);
    expect(mocks.sessionStatsAuthoritative.mock.calls.map((call) => call[0]).sort()).toEqual([
      "legacy-a",
      "legacy-b",
    ]);
    
    await expect(runAnalyticsBackfillPass()).resolves.toBe(0);
    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledTimes(2);
  });


  it("remirrors a v3 stub that only counted user input after the engine moved to Rust", async () => {
    const stub = {
      version: RUNTIME_ANALYTICS_VERSION,
      updatedAt: now,
      steps: 0,
      completedRuns: 0,
      completedRunSteps: 0,
      toolCalls: 0,
      toolCounts: {},
      usage: {
        input: 0,
        output: 0,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
        requests: 0,
        recorded: 0,
        missing: 0,
      },
      models: {},
      durationMs: 0,
      userInputCount: 2,
      lastUserInputId: "msg-1",
      lastStepId: null,
      lastCompletedRunId: null,
    };
    const session: TestSession = {
      id: "v3-stub-session",
      projectId: "project-v3-stub",
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: "V3 stub",
      prompt: "V3 stub",
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata: { runtimeAnalytics: stub },
    };
    expect(needsSessionAnalyticsRemirror(session)).toBe(true);
    expect(needsSessionAnalyticsRemirror({
      ...session,
      sessionMetadata: { runtimeAnalytics: completeAnalytics(3) },
    })).toBe(false);
    mocks.listSessionProjection.mockImplementation(async () => [structuredClone(session)]);
    mocks.sessionStatsAuthoritative.mockResolvedValue({
      roundCount: 4,
      completedRunCount: 2,
      completedRunSteps: 4,
      toolCallCount: 6,
      toolBreakdown: { read_file: 6 },
      modelBreakdown: {
        "deepseek-v4-flash": { steps: 4, input: 4000, output: 800, total: 4800 },
      },
      usage: {
        self: {
          input: 4000,
          output: 800,
          reasoning: 10,
          cacheRead: 1200,
          cacheWrite: 50,
          total: 4800,
        },
      },
      coverage: { self: { requests: 4, recorded: 4, missing: 0 } },
      runningDuration: 12_000,
      userInputCount: 2,
      lastStepId: "step-4",
      lastCompletedRunId: "run-2",
    });
    mocks.sessionPatch.mockImplementation(async (_id, _req, patch: Record<string, unknown>) => {
      session.sessionMetadata = {
        ...session.sessionMetadata,
        ...(patch.sessionMetadata as Record<string, unknown>),
      };
      return session;
    });

    const result = await projectAnalytics(session.projectId);

    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledExactlyOnceWith(
      session.id,
      null,
      { tree: false },
    );
    const written = session.sessionMetadata.runtimeAnalytics as {
      steps: number;
      durationMs: number;
      usage: { input: number; output: number };
      mirroredActivity: string;
    };
    expect(written).toMatchObject({
      version: RUNTIME_ANALYTICS_VERSION,
      steps: 4,
      completedRuns: 2,
      toolCalls: 6,
      durationMs: 12_000,
      userInputCount: 2,
      usage: { input: 4000, output: 800, total: 4800 },
      mirroredActivity: now,
    });
    expect(result.sessions[0].analytics?.steps).toBe(4);
    expect(result.totals.tokens.total).toBe(4800);
    expect(needsSessionAnalyticsRemirror(session)).toBe(false);

    invalidateProjectAnalytics();
    mocks.sessionStatsAuthoritative.mockClear();
    await runAnalyticsBackfillPass();
    expect(mocks.sessionStatsAuthoritative).not.toHaveBeenCalled();
  });

  it("remirrors again when a later run changes the activity key", async () => {
    const session: TestSession & { activeRunId?: string | null } = {
      id: "v3-activity-session",
      projectId: "project-v3-activity",
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: "V3 activity",
      prompt: "V3 activity",
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata: {
        runtimeAnalytics: {
          ...completeAnalytics(1),
          mirroredActivity: now,
        },
      },
    };
    expect(needsSessionAnalyticsRemirror(session)).toBe(false);
    session.activeRunId = "run-later";
    expect(needsSessionAnalyticsRemirror({ ...session, status: "running" } as never)).toBe(true);
    mocks.listSessionProjection.mockImplementation(async () => [structuredClone(session)]);
    mocks.sessionStatsAuthoritative.mockResolvedValue({
      roundCount: 2,
      usage: { self: { input: 2000, output: 400, total: 2400 } },
      coverage: { self: { requests: 2, recorded: 2, missing: 0 } },
    });
    mocks.sessionPatch.mockResolvedValue({});

    await runAnalyticsBackfillPass();

    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledOnce();
    const patch = mocks.sessionPatch.mock.calls[0][2] as {
      sessionMetadata: { runtimeAnalytics: { mirroredActivity: string; steps: number } };
    };
    expect(patch.sessionMetadata.runtimeAnalytics.mirroredActivity).toBe("run-later");
    expect(patch.sessionMetadata.runtimeAnalytics.steps).toBe(2);
  });

  it("remirrors a settled session after an auxiliary model call completes", async () => {
    const session: TestSession = {
      id: "auxiliary-activity-session",
      projectId: "project-auxiliary-activity",
      parentSessionId: null,
      childSessionIds: [],
      status: "completed",
      title: "Auxiliary usage",
      prompt: "Auxiliary usage",
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      sessionMetadata: {
        runtimeAnalytics: { ...completeAnalytics(1), mirroredActivity: now },
        contextLimit: 10_000,
        contextUsage: measuredContextUsageSnapshot(null, 1000, "step-1", 10_000),
      },
    };
    mocks.listSessionProjection.mockImplementation(async () => [structuredClone(session)]);
    await runAnalyticsBackfillPass();
    expect(mocks.sessionStatsAuthoritative).not.toHaveBeenCalled();

    session.sessionMetadata.lastAuxiliaryUsageId = "aux-title";
    mocks.sessionStatsAuthoritative.mockResolvedValue({
      roundCount: 1,
      usage: { self: { input: 1500, output: 300, total: 1800 } },
      modelBreakdown: {
        main: { steps: 1, input: 1000, output: 200, total: 1200 },
        title: { steps: 0, input: 500, output: 100, total: 600 },
      },
    });
    mocks.sessionPatch.mockImplementation(async (_id, _requestId, patch) => {
      session.sessionMetadata = { ...session.sessionMetadata, ...patch.sessionMetadata };
    });
    const stats = await projectAnalytics(session.projectId);

    expect(stats.pendingBackfill).toBe(0);
    expect(stats.models).toContainEqual(expect.objectContaining({ model: "title", total: 600 }));
    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledOnce();
    await runAnalyticsBackfillPass();
    expect(mocks.sessionStatsAuthoritative).toHaveBeenCalledOnce();
  });

  it("shares a slow background pass instead of stacking scans", async () => {
    vi.useFakeTimers();
    try {
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      mocks.listSessionProjection.mockImplementation(async () => {
        await pending;
        return [];
      });
      mocks.sessionMaintenance.mockResolvedValue({ revision: 'one' });
      startAnalyticsBackfill();
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.listSessionProjection).toHaveBeenCalledTimes(1);
      release();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.listSessionProjection).toHaveBeenCalledTimes(1);
      mocks.sessionMaintenance.mockResolvedValue({ revision: 'two' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.listSessionProjection).toHaveBeenCalledTimes(2);
    } finally {
      await stopAnalyticsBackfill();
      vi.useRealTimers();
    }
  });
});
