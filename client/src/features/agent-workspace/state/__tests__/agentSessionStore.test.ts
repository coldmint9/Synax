import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type AgentSession,
  type QueuedInput,
} from "../../../../adapters/transport/agentRuntime";
import {
  clearScheduledSessionRefresh,
  resetWorkspaceSessionCache,
  useAgentSessionStore,
} from "../agentSessionStore";
import { materializeLiveBlocks } from "../../streamingLiveBlocks";
import { usePendingSubmissionStore } from "../pendingSubmissionStore";

vi.mock("../../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    getSessionSummary: vi.fn(async () => ({
      session: { id: "child-1", parentSessionId: "parent-a" },
    })),
    listSessions: vi.fn(async () => ({
      items: [],
      totalCount: 0,
      countByStatus: {},
    })),
    listInputQueue: vi.fn(async () => ({ items: [] })),
    enqueueInput: vi.fn(async () => ({ items: [] })),
    createSession: vi.fn(async (body) => ({
      session: {
        id: "ars_new",
        projectId: body.projectId,
        parentSessionId: null,
        childSessionIds: [],
        nodeId: null,
        profileId: body.profileId,
        status: "running",
        title: null,
        prompt: body.prompt,
        contextSnapshotId: null,
        thinkingMode: "standard",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        completedAt: null,
        resultSummary: null,
        blockedReason: null,
        skillIds: body.skillIds ?? [],
        activeRunId: null,
        pendingResumeToken: null,
        sessionMetadata: body.sessionMetadata ?? null,
      },
    })),
    // Optimistic stop/continue asks the transport before its reply lands.
    cancelSession: vi.fn(async () => null),
    submitRun: vi.fn(async () => ({ run: { id: "run-1" }, reused: false })),
  },
}));

afterEach(() => {
  resetWorkspaceSessionCache();
  useAgentSessionStore.setState({
    projectId: null,
    draftMode: "chat",
    sessions: [],
    sessionListTotal: null,
    sessionListOffset: 0,
    sessionListLoadedAt: 0,
    sessionListLoading: false,
    sessionListError: null,
    selectedSessionId: null,
    panelOpen: false,
    runs: [],
    steps: [],
    events: [],
    messages: [],
    toolCalls: [],
    childSessions: {},
    permissions: [],
    sessionStats: null,
    sessionTodos: [],
    sessionInvocationUsage: null,
    readSessionMarkers: {},
    sessionDetailCache: {},
    streamingStepId: null,
    streamingLive: {
      blocks: [],
      pendingThinking: "",
      pendingText: "",
      pendingToolCalls: [],
    },
    streamingCompletedSteps: [],
    inputQueues: {},
  });
  vi.clearAllMocks();
});

describe("useAgentSessionStore.setProjectId", () => {
  it("clears session selection and detail state when switching projects", () => {
    useAgentSessionStore.setState({
      projectId: "project-a",
      selectedSessionId: "session-a",
      panelOpen: true,
      messages: [
        {
          id: "m1",
          sessionId: "session-a",
          role: "user",
          content: "hello",
          createdAt: "",
        },
      ],
      steps: [
        {
          id: "s1",
          runId: "r1",
          sessionId: "session-a",
          stepIndex: 0,
          status: "completed",
          createdAt: "",
          updatedAt: "",
        },
      ],
    });

    useAgentSessionStore.getState().setProjectId("project-b");

    const state = useAgentSessionStore.getState();
    expect(state.projectId).toBe("project-b");
    expect(state.selectedSessionId).toBeNull();
    expect(state.panelOpen).toBe(false);
    expect(state.messages).toEqual([]);
    expect(state.steps).toEqual([]);
    expect(agentRuntimeApi.listSessions).toHaveBeenCalledWith({
      projectId: "project-b",
      limit: 30,
    });
  });

  it("is a no-op when projectId is unchanged", () => {
    useAgentSessionStore.setState({
      projectId: "project-a",
      selectedSessionId: "session-a",
      panelOpen: true,
    });

    useAgentSessionStore.getState().setProjectId("project-a");

    expect(useAgentSessionStore.getState().selectedSessionId).toBe("session-a");
    expect(useAgentSessionStore.getState().panelOpen).toBe(true);
    expect(agentRuntimeApi.listSessions).not.toHaveBeenCalled();
  });
});

describe("useAgentSessionStore.loadMoreSessions", () => {
  it("requests the next batch of 20 sessions at the current offset", async () => {
    useAgentSessionStore.setState({
      projectId: "project-a",
      sessionListTotal: 40,
      sessionListOffset: 20,
    });

    await useAgentSessionStore.getState().loadMoreSessions();

    expect(agentRuntimeApi.listSessions).toHaveBeenCalledWith({
      projectId: "project-a",
      limit: 20,
      offset: 20,
    });
  });
});

describe("useAgentSessionStore input queue", () => {
  const item: QueuedInput = { id: "consumed-item", message: "Queued input", model: null, enqueuedAt: "" };

  it("coalesces changes during a queue read without publishing the stale snapshot", async () => {
    let releaseFirst!: (value: { items: QueuedInput[] }) => void;
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const firstResponse = new Promise<{ items: QueuedInput[] }>(
      (resolve) => {
        releaseFirst = resolve;
      },
    );
    let calls = 0;
    vi.mocked(agentRuntimeApi.listInputQueue).mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        firstStarted();
        return firstResponse;
      }
      return { items: [] };
    });

    const firstLoad = useAgentSessionStore
      .getState()
      .loadInputQueue("session-a");
    await firstStartedPromise;
    const secondLoad = useAgentSessionStore
      .getState()
      .loadInputQueue("session-a");
    const thirdLoad = useAgentSessionStore.getState().loadInputQueue("session-a");
    const published: QueuedInput[][] = [];
    const unsubscribe = useAgentSessionStore.subscribe(state => {
      published.push(state.inputQueues["session-a"]);
    });
    
    await Promise.resolve();

    releaseFirst({ items: [item] });
    await Promise.all([firstLoad, secondLoad, thirdLoad]);
    unsubscribe();

    expect(agentRuntimeApi.listInputQueue).toHaveBeenCalledTimes(2);
    expect(published).toEqual([[]]);
    expect(useAgentSessionStore.getState().inputQueues["session-a"]).toEqual(
      [],
    );
  });

  it("shows the queued draft before the reply, then retires it without reviving a consumed item", async () => {
    let finish!: (result: { items: QueuedInput[]; projectionRevision: number }) => void;
    vi.mocked(agentRuntimeApi.enqueueInput).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const store = useAgentSessionStore.getState();
    const sending = store.enqueueSessionInput("busy", { message: "queued input" });
    const preview = useAgentSessionStore.getState().pendingQueueItems.busy[0];
    expect(preview.message).toBe("queued input");
    store.setInputQueue("busy", [], 3);
    finish({ items: [preview], projectionRevision: 2 });
    expect(await sending).toBe("queued");
    expect(useAgentSessionStore.getState().pendingQueueItems.busy).toBeUndefined();
    expect(useAgentSessionStore.getState().inputQueues.busy).toEqual([]);
  });

  it("reconciles the queue after enqueueing instead of applying the enqueue response snapshot", async () => {
    vi.mocked(agentRuntimeApi.enqueueInput).mockResolvedValue({
      items: [item],
    });
    vi.mocked(agentRuntimeApi.listInputQueue).mockResolvedValue({ items: [] });

    await useAgentSessionStore.getState().enqueueSessionInput("session-a", {
      message: "queued message",
    });

    expect(useAgentSessionStore.getState().inputQueues["session-a"]).toEqual(
      [],
    );
  });
});

describe("useAgentSessionStore.submitSessionDraft", () => {

  it("falls back to message when prompt is omitted", async () => {
    await useAgentSessionStore.getState().submitSessionDraft("project-a", {
      message: "plain message",
    });

    expect(agentRuntimeApi.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "plain message",
        sessionMetadata: {
          mode: "chat",
          source: "session-page",
          userPrompt: "plain message",
        },
      }),
    );
  });

  it("starts from an attached procedure when the user typed nothing", async () => {
    const procedure = "# Review changes (procedure)\n\nReview the uncommitted changes.";
    await useAgentSessionStore.getState().submitSessionDraft("project-a", {
      message: "",
      contentParts: [{ type: "text", text: procedure, attachmentName: "Review changes.md" }],
    });

    
    expect(agentRuntimeApi.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: procedure,
        sessionMetadata: {
          mode: "chat",
          source: "session-page",
          userPrompt: procedure,
        },
      }),
    );
  });

  it("still rejects a submission with nothing to send", async () => {
    await expect(
      useAgentSessionStore.getState().submitSessionDraft("project-a", { message: "" }),
    ).rejects.toThrow("Session message is required.");
  });
});

describe("useAgentSessionStore.fetchChildSessions", () => {
  const child = (id: string, name: string) =>
    ({
      id,
      parentSessionId: "parent-a",
      sessionMetadata: { subagentName: name },
    }) as never;

  it("merges a targeted read with the children already known", async () => {
    useAgentSessionStore.setState({
      childSessions: { "parent-a": [child("child-1", "前哨")] },
    });
    vi.mocked(agentRuntimeApi.getSessionSummary).mockResolvedValue({
      session: child("child-2", "审校"),
    } as never);

    await useAgentSessionStore
      .getState()
      .fetchChildSessions("parent-a", ["child-2"]);

    expect(
      useAgentSessionStore
        .getState()
        .childSessions["parent-a"].map((item) => item.id),
    ).toEqual(["child-1", "child-2"]);
  });

  it("replaces the set with the authoritative child list", async () => {
    useAgentSessionStore.setState({
      childSessions: { "parent-a": [child("child-1", "前哨")] },
    });
    vi.mocked(agentRuntimeApi.listSessions).mockResolvedValue({
      items: [child("child-2", "审校")],
      totalCount: 1,
      countByStatus: {},
    } as never);

    await useAgentSessionStore.getState().fetchChildSessions("parent-a");

    expect(
      useAgentSessionStore
        .getState()
        .childSessions["parent-a"].map((item) => item.id),
    ).toEqual(["child-2"]);
  });
});
describe("optimistic pause and resume", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function sessionRow(overrides: Partial<AgentSession> = {}): AgentSession {
    return {
      id: "s1",
      projectId: "p1",
      parentSessionId: null,
      childSessionIds: [],
      nodeId: null,
      profileId: "synax",
      status: "running",
      title: "t",
      prompt: "t",
      contextSnapshotId: null,
      thinkingMode: "standard",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      completedAt: null,
      resultSummary: null,
      blockedReason: null,
      skillIds: [],
      activeRunId: "run-1",
      pendingResumeToken: null,
      sessionMetadata: { mode: "chat" },
      ...overrides,
    } as AgentSession;
  }

  beforeEach(() => {
    
    useAgentSessionStore.setState({
      projectId: null,
      selectedSessionId: null,
      sessions: [],
    });
    vi.mocked(agentRuntimeApi.cancelSession).mockReset();
    vi.mocked(agentRuntimeApi.submitRun).mockReset();
  });

  afterEach(() => {
    clearScheduledSessionRefresh();
  });

  it("ends the run before the stop request is answered", async () => {
    const stop = deferred<null>();
    vi.mocked(agentRuntimeApi.cancelSession).mockReturnValue(stop.promise as never);
    useAgentSessionStore.setState({ sessions: [sessionRow()] });

    const pending = useAgentSessionStore.getState().cancelSessionRun("s1");

    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "interrupted",
      activeRunId: null,
    });
    
    expect(agentRuntimeApi.cancelSession).toHaveBeenCalledWith("s1", "run-1");

    stop.resolve(null);
    await pending;
    expect(useAgentSessionStore.getState().sessions[0].status).toBe("interrupted");
  });

  it("hands the row back to the running execution when the stop is refused", async () => {
    vi.mocked(agentRuntimeApi.cancelSession).mockRejectedValue(
      new Error("RUN_CHANGED"),
    );
    useAgentSessionStore.setState({ sessions: [sessionRow()] });

    await expect(
      useAgentSessionStore.getState().cancelSessionRun("s1"),
    ).rejects.toThrow("RUN_CHANGED");

    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "running",
      activeRunId: "run-1",
      updatedAt: "2026-01-01T00:00:00Z",
    });
  });

  it("does not roll back a new run when an older stop request fails", async () => {
    const stop = deferred<null>();
    vi.mocked(agentRuntimeApi.cancelSession).mockReturnValue(stop.promise as never);
    useAgentSessionStore.setState({ sessions: [sessionRow()] });
    const stopping = useAgentSessionStore.getState().cancelSessionRun("s1");
    useAgentSessionStore.getState().patchSession("s1", {
      status: "running", activeRunId: "run-2", updatedAt: "2026-12-07T00:00:00Z",
    });
    stop.reject(new Error("Late stop error"));
    await expect(stopping).rejects.toThrow("Late stop error");
    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "running", activeRunId: "run-2",
    });
  });

  it("captures an unknown run admission and orders the next network send after stop acknowledgement", async () => {
    const first = deferred<{ run: { id: string; sessionId: string; status: string }; reused: boolean }>();
    const second = deferred<{ run: { id: string; sessionId: string; status: string }; reused: boolean }>();
    vi.mocked(agentRuntimeApi.submitRun).mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);
    const stopAck = deferred<null>();
    vi.mocked(agentRuntimeApi.cancelSession).mockReturnValue(stopAck.promise as never);
    useAgentSessionStore.setState({ sessions: [sessionRow({ status: "completed", activeRunId: null })] });
    const oldSend = useAgentSessionStore.getState().sendSessionMessage("s1", { message: "Old request" });
    const stopping = useAgentSessionStore.getState().cancelSessionRun("s1");
    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({ status: "interrupted", activeRunId: null });
    expect(usePendingSubmissionStore.getState().items.s1).toBeUndefined();
    expect(agentRuntimeApi.cancelSession).not.toHaveBeenCalled();
    const oldRequestId = vi.mocked(agentRuntimeApi.submitRun).mock.calls[0][2];
    const oldRun = { id: "old-run", sessionId: "s1", status: "running",
      metadata: { runtime: { requestId: oldRequestId } } } as never;
    useAgentSessionStore.getState().applyLiveEvent({ type: "runtime_state", sessionId: "s1", run: oldRun,
      patch: { status: "running", activeRunId: "old-run" }, reset: false, refresh: false });
    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({ status: "interrupted", activeRunId: null });
    const newSend = useAgentSessionStore.getState().sendSessionMessage("s1", { message: "New request" });
    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({ status: "running", activeRunId: null });
    expect(usePendingSubmissionStore.getState().items.s1?.message.content).toBe("New request");
    expect(agentRuntimeApi.submitRun).toHaveBeenCalledTimes(1);
    first.resolve({ run: { id: "old-run", sessionId: "s1", status: "running" }, reused: false });
    await oldSend;
    expect(agentRuntimeApi.submitRun).toHaveBeenCalledTimes(1);
    stopAck.resolve(null); await stopping;
    second.resolve({ run: { id: "new-run", sessionId: "s1", status: "running" }, reused: false });
    await newSend;
    expect(agentRuntimeApi.cancelSession).toHaveBeenCalledExactlyOnceWith("s1", "old-run");
    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({ status: "running", activeRunId: "new-run" });
    expect(usePendingSubmissionStore.getState().items.s1?.message.content).toBe("New request");
  });

  it("does not issue an unscoped stop when no run or pending admission is known", async () => {
    useAgentSessionStore.setState({ sessions: [sessionRow({ activeRunId: null })] });
    await useAgentSessionStore.getState().cancelSessionRun("s1");
    expect(agentRuntimeApi.cancelSession).not.toHaveBeenCalled();
    expect(useAgentSessionStore.getState().sessions[0].status).toBe("interrupted");
  });

  it("accepts authoritative old-run recovery when Stop and the pending next send both fail", async () => {
    const accepted = deferred<{ run: never; reused: boolean }>();
    const stopAck = deferred<null>();
    vi.mocked(agentRuntimeApi.submitRun).mockReturnValueOnce(accepted.promise)
      .mockRejectedValueOnce(new Error("Run still active"));
    vi.mocked(agentRuntimeApi.cancelSession).mockReturnValue(stopAck.promise as never);
    useAgentSessionStore.setState({ sessions: [sessionRow({ status: "completed", activeRunId: null })] });
    const oldSend = useAgentSessionStore.getState().sendSessionMessage("s1", { message: "Original request" });
    const stopping = useAgentSessionStore.getState().cancelSessionRun("s1");
    const nextSend = useAgentSessionStore.getState().sendSessionMessage("s1", { message: "New request" });
    const requestId = vi.mocked(agentRuntimeApi.submitRun).mock.calls[0][2];
    const run = { id: "original-run", sessionId: "s1", status: "running", metadata: { runtime: { requestId } } } as never;
    accepted.resolve({ run, reused: false }); await oldSend;
    const stopFailure = expect(stopping).rejects.toThrow("Cannot stop");
    const sendFailure = expect(nextSend).rejects.toThrow("Run still active");
    stopAck.reject(new Error("Cannot stop"));
    await stopFailure; await sendFailure;
    useAgentSessionStore.getState().applyLiveEvent({ type: "runtime_state", sessionId: "s1", run,
      patch: { status: "running", activeRunId: "original-run" }, reset: false, refresh: false });
    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({ status: "running", activeRunId: "original-run" });
  });

  it("settles visible tools, approvals and streaming before the host replies", async () => {
    const stop = deferred<null>();
    vi.mocked(agentRuntimeApi.cancelSession).mockReturnValue(stop.promise as never);
    useAgentSessionStore.setState({ sessions: [sessionRow()], selectedSessionId: "s1",
      runs: [{ id: "run-1", sessionId: "s1", status: "running" } as never],
      steps: [{ id: "step-1", runId: "run-1", sessionId: "s1", status: "running" } as never],
      toolCalls: [{ id: "tool-1", runId: "run-1", sessionId: "s1", status: "running" } as never],
      permissions: [{ id: "approval-1", runId: "run-1", sessionId: "s1", resolvedAt: null } as never],
      streamingStepId: "step-1",
    });
    const stopping = useAgentSessionStore.getState().cancelSessionRun("s1");
    const state = useAgentSessionStore.getState();
    expect(state.runs[0].status).toBe("interrupted");
    expect(state.steps[0].status).toBe("cancelled");
    expect(state.toolCalls[0].status).toBe("cancelled");
    expect(state.permissions[0]).toMatchObject({ userReply: "reject", resolvedAt: expect.any(String) });
    expect(state.streamingStepId).toBeNull();
    stop.resolve(null); await stopping;
  });

  it("ignores old run snapshots and steps after stop without disturbing a new run", async () => {
    const stop = deferred<null>();
    vi.mocked(agentRuntimeApi.cancelSession).mockReturnValue(stop.promise as never);
    useAgentSessionStore.setState({ sessions: [sessionRow()], selectedSessionId: "s1" });
    const stopping = useAgentSessionStore.getState().cancelSessionRun("s1");
    useAgentSessionStore.getState().patchSession("s1", { status: "running", activeRunId: "run-2" });
    useAgentSessionStore.getState().applyLiveEvent({ type: "step_started", stepId: "new-step", stepIndex: 0,
      step: { id: "new-step", sessionId: "s1", runId: "run-2", status: "running" } as never,
    }, "s1");
    useAgentSessionStore.getState().applyLiveEvent({ type: "message_delta", stepId: "new-step", delta: "new answer" }, "s1");
    useAgentSessionStore.getState().applyLiveEvent({ type: "runtime_snapshot", sessionId: "s1",
      session: sessionRow(), run: { id: "run-1", sessionId: "s1", status: "running" } as never,
      cursor: 0, completedStepIds: [], liveChunks: [],
    }, "s1");
    useAgentSessionStore.getState().applyLiveEvent({ type: "step_started", stepId: "old-step", stepIndex: 1,
      step: { id: "old-step", sessionId: "s1", runId: "run-1", status: "running" } as never,
    }, "s1");
    useAgentSessionStore.getState().applyLiveEvent({ type: "message_delta", stepId: "old-step", delta: "late old answer" }, "s1");
    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({ status: "running", activeRunId: "run-2" });
    expect(useAgentSessionStore.getState().streamingStepId).toBe("new-step");
    expect(materializeLiveBlocks(useAgentSessionStore.getState().streamingLive)).toEqual([{ type: "text", content: "new answer" }]);
    stop.resolve(null); await stopping;
  });

  it("paints running before the continuation is admitted", async () => {
    const accepted = deferred<{ run: { id: string }; reused: boolean }>();
    vi.mocked(agentRuntimeApi.submitRun).mockReturnValue(accepted.promise as never);
    useAgentSessionStore.setState({
      sessions: [sessionRow({ status: "interrupted", activeRunId: null })],
    });

    const pending = useAgentSessionStore.getState().resumeSession("s1");

    expect(useAgentSessionStore.getState().sessions[0].status).toBe("running");

    accepted.resolve({ run: { id: "run-2" }, reused: false });
    await pending;
  });

  it("restores the stopped session when continuation is refused", async () => {
    vi.mocked(agentRuntimeApi.submitRun).mockRejectedValue(
      new Error("Execution shutdown is pending."),
    );
    useAgentSessionStore.setState({
      sessions: [sessionRow({ status: "interrupted", activeRunId: null })],
    });

    await expect(
      useAgentSessionStore.getState().resumeSession("s1"),
    ).rejects.toThrow("shutdown is pending");

    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "interrupted",
      activeRunId: null,
      updatedAt: "2026-01-01T00:00:00Z",
    });
  });

  it("paints a new turn immediately and sequences its network admission after logical stop", async () => {
    const stop = deferred<null>();
    vi.mocked(agentRuntimeApi.cancelSession).mockReturnValue(stop.promise as never);
    useAgentSessionStore.setState({ sessions: [sessionRow()] });

    const pausing = useAgentSessionStore.getState().cancelSessionRun("s1");
    // Paint immediately; only network admission waits for the logical stop acknowledgement.
    const resumed = useAgentSessionStore.getState().resumeSession("s1");

    await Promise.resolve();
    expect(useAgentSessionStore.getState().sessions[0].status).toBe("running");
    expect(agentRuntimeApi.submitRun).not.toHaveBeenCalled();

    stop.resolve(null);
    await pausing;
    await resumed;
    expect(agentRuntimeApi.submitRun).toHaveBeenCalledWith(
      "s1",
      expect.anything(),
      expect.any(String),
      "continue",
    );
  });
});
