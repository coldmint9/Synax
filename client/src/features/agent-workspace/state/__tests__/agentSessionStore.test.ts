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

  it("paints paused before the stop request is answered", async () => {
    const stop = deferred<null>();
    vi.mocked(agentRuntimeApi.cancelSession).mockReturnValue(stop.promise as never);
    useAgentSessionStore.setState({ sessions: [sessionRow()] });

    const pending = useAgentSessionStore.getState().cancelSessionRun("s1");

    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "paused",
      activeRunId: null,
    });
    
    expect(agentRuntimeApi.cancelSession).toHaveBeenCalledWith("s1", "run-1");

    stop.resolve(null);
    await pending;
    expect(useAgentSessionStore.getState().sessions[0].status).toBe("paused");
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

  it("paints running before the continuation is admitted", async () => {
    const accepted = deferred<{ run: { id: string }; reused: boolean }>();
    vi.mocked(agentRuntimeApi.submitRun).mockReturnValue(accepted.promise as never);
    useAgentSessionStore.setState({
      sessions: [sessionRow({ status: "paused", activeRunId: null })],
    });

    const pending = useAgentSessionStore.getState().resumeSession("s1");

    expect(useAgentSessionStore.getState().sessions[0].status).toBe("running");

    accepted.resolve({ run: { id: "run-2" }, reused: false });
    await pending;
  });

  it("keeps the play key when the continuation is refused", async () => {
    vi.mocked(agentRuntimeApi.submitRun).mockRejectedValue(
      new Error("Execution shutdown is pending."),
    );
    useAgentSessionStore.setState({
      sessions: [sessionRow({ status: "paused", activeRunId: null })],
    });

    await expect(
      useAgentSessionStore.getState().resumeSession("s1"),
    ).rejects.toThrow("shutdown is pending");

    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "paused",
      activeRunId: null,
      updatedAt: "2026-01-01T00:00:00Z",
    });
  });

  it("waits for a settling pause before asking the host to continue", async () => {
    const stop = deferred<null>();
    vi.mocked(agentRuntimeApi.cancelSession).mockReturnValue(stop.promise as never);
    useAgentSessionStore.setState({ sessions: [sessionRow()] });

    const pausing = useAgentSessionStore.getState().cancelSessionRun("s1");
    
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
