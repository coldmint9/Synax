import { ensureSessionLiveSubscription } from "../../../adapters/transport/sessionLiveClient";
import {
  RuntimeStreamProjector,
  type RuntimeStreamRecord,
} from "../../../adapters/transport/runtimeStream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type AgentInteraction,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import {
  useAgentSessionStore,
  isSessionUnread,
} from "../state/agentSessionStore";
import {
  canSwitchSessionMode,
  canEnqueueSessionInput,
  isSessionComposerLocked,
  isSessionModeSwitchDeferred,
} from "../sessionComposerState";
import { isAgentWorkspaceSession } from "../sessionBuckets";

vi.mock("../../../adapters/transport/sessionLiveClient", () => ({
  ensureSessionLiveSubscription: vi.fn(),
  releaseSessionLiveSubscription: vi.fn(),
}));

const session: AgentSession = {
  id: "s1",
  projectId: "p1",
  parentSessionId: null,
  childSessionIds: [],
  nodeId: null,
  profileId: "synax",
  status: "completed",
  title: null,
  prompt: "Task",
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
  sessionMetadata: { mode: "chat", permissionTier: "auto" },
};
const interaction: AgentInteraction = {
  id: "i1",
  sessionId: "s1",
  runId: "r1",
  stepId: "step1",
  toolCallId: "tool1",
  kind: "clarification",
  revision: 1,
  status: "pending",
  request: { title: "Question", questions: [] },
  response: null,
  createdAt: "",
  resolvedAt: null,
};

beforeEach(() => {
  vi.restoreAllMocks();
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    sessions: [session],
    selectedSessionId: "s1",
    interactionState: {
      sessionId: "s1",
      items: [],
      loading: false,
      error: null,
    },
  });
});

function mockRunTransport(state: RuntimeStreamRecord["state"]) {
  let deliver!: Parameters<typeof ensureSessionLiveSubscription>[1];
  vi.mocked(ensureSessionLiveSubscription).mockImplementation(
    (_id, handler) => {
      deliver = handler;
    },
  );
  vi.spyOn(agentRuntimeApi, "submitRun").mockImplementation(async () => {
    const projector = new RuntimeStreamProjector();
    for (const [index, type] of ["event", "done"].entries()) {
      const record: RuntimeStreamRecord = {
        sequence: index + 1,
        sessionId: "s1",
        runId: "r1",
        chunk: { type },
        state,
      };
      for (const event of projector.record(record)) deliver(event);
    }
    return {
      reused: false,
      run: {
        id: "r1",
        sessionId: "s1",
        status: "queued",
        startedAt: "",
        completedAt: null,
        triggerMessageId: null,
        currentStep: 0,
        stopReason: null,
        model: null,
        metadata: {},
      },
    };
  });
}

describe("session mode boundaries", () => {
  it.each([
    "running",
    "queued",
    "waiting_input",
    "waiting_permission",
  ] as const)("queues the switch while %s instead of refusing it", (status) => {
    const busy = { ...session, status };
    expect(canSwitchSessionMode(busy)).toBe(true);
    expect(isSessionModeSwitchDeferred(busy)).toBe(true);
  });
  it("lands a switch immediately only on an idle native primary", () => {
    expect(canSwitchSessionMode(session)).toBe(true);
    expect(isSessionModeSwitchDeferred(session)).toBe(false);
    expect(
      isSessionModeSwitchDeferred(session, { hasPendingInteractions: true }),
    ).toBe(true);
    expect(
      isSessionModeSwitchDeferred(session, { hasPendingPermissions: true }),
    ).toBe(true);
    expect(
      isSessionModeSwitchDeferred({ ...session, activeRunId: "r1" }),
    ).toBe(true);
    expect(
      isSessionModeSwitchDeferred({
        ...session,
        pendingResumeToken: "interaction:i1",
      }),
    ).toBe(true);
    expect(
      canSwitchSessionMode({ ...session, parentSessionId: "parent" }),
    ).toBe(false);
    expect(
      canSwitchSessionMode({
        ...session,
        sessionMetadata: { mode: "plan_node" },
      }),
    ).toBe(false);
    expect(
      canSwitchSessionMode({ ...session, model: "codex-acp/default" }),
    ).toBe(false);
    expect(
      canSwitchSessionMode({
        ...session,
        sessionMetadata: { acp: { engineModel: "pi-acp/default" } },
      }),
    ).toBe(false);
    expect(canSwitchSessionMode(undefined, { externalBackend: true })).toBe(false);
  });
  it("marks waiting input unread and locks free text rather than enqueueing default answers", () => {
    const waiting = { ...session, status: "waiting_input" as const };
    expect(isSessionComposerLocked(waiting)).toBe(true);
    expect(canEnqueueSessionInput(waiting)).toBe(false);
    expect(isSessionUnread(waiting, {})).toBe(true);
    expect(
      isSessionComposerLocked(session, { hasPendingInteractions: true }),
    ).toBe(true);
  });
  it("keeps plan sessions reachable through the existing composer route", () => {
    expect(
      isAgentWorkspaceSession({
        ...session,
        sessionMetadata: { mode: "plan" },
      }),
    ).toBe(true);
  });
  it.each(["chat", "plan", "goal"] as const)(
    "creates %s mode in metadata without changing permissions",
    async (mode) => {
      vi.spyOn(agentRuntimeApi, "createSession").mockResolvedValue({
        session,
        profile: {} as never,
        context: null,
      });
      useAgentSessionStore.getState().setDraftMode(mode);
      await useAgentSessionStore
        .getState()
        .submitSessionDraft("p1", {
          message: "Task",
          permissionTier: "auto",
        });
      expect(agentRuntimeApi.createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          permissionTier: "auto",
          sessionMetadata: expect.objectContaining({ mode }),
        }),
      );
    },
  );
  it("rejects non-chat ACP drafts before creating a session", async () => {
    vi.spyOn(agentRuntimeApi, "createSession");
    await expect(
      useAgentSessionStore
        .getState()
        .submitSessionDraft("p1", {
          message: "Task",
          model: "codex-acp/default",
          mode: "goal",
        }),
    ).rejects.toThrow("native Synax");
    expect(agentRuntimeApi.createSession).not.toHaveBeenCalled();
  });
  it("uses the server mode metadata and preserves it if a later switch fails", async () => {
    vi.spyOn(agentRuntimeApi, "updateSessionMode")
      .mockResolvedValueOnce({
        session: {
          ...session,
          sessionMetadata: {
            ...session.sessionMetadata,
            mode: "goal",
            goal: {
              version: 2,
              objective: "Task",
              doneWhen: null,
              status: "paused",
              rounds: 0,
              maxRounds: 20,
              idleRounds: 0,
              updatedAt: "2026-11-27T00:00:00.000Z",
            },
            plan: null,
          },
        },
      })
      .mockRejectedValueOnce(new Error("Run started"));
    await useAgentSessionStore.getState().updateSessionMode("s1", "goal");
    expect(
      useAgentSessionStore.getState().sessions[0].sessionMetadata,
    ).toMatchObject({
      mode: "goal",
      permissionTier: "auto",
      goal: { status: "paused" },
      plan: null,
    });
    await expect(
      useAgentSessionStore.getState().updateSessionMode("s1", "plan"),
    ).rejects.toThrow("Run started");
    expect(
      useAgentSessionStore.getState().sessions[0].sessionMetadata?.mode,
    ).toBe("goal");
  });
  it.each([
    null,
    { sessionId: "s1", items: [interaction], loading: false, error: null },
    { sessionId: "s1", items: [], loading: false, error: "Offline" },
  ])(
    "sends the switch while requests are pending and keeps it queued on the session",
    async (interactionState) => {
      useAgentSessionStore.setState({ interactionState });
      const update = vi
        .spyOn(agentRuntimeApi, "updateSessionMode")
        .mockResolvedValue({
          session: {
            ...session,
            sessionMetadata: { ...session.sessionMetadata, pendingMode: "goal" },
          },
        });
      await useAgentSessionStore.getState().updateSessionMode("s1", "goal");
      expect(update).toHaveBeenCalledWith("s1", "goal");
      expect(
        useAgentSessionStore.getState().sessions[0].sessionMetadata,
      ).toMatchObject({ mode: "chat", pendingMode: "goal" });
    },
  );
  it("does not turn a durable waiting event followed by stream done into completion", async () => {
    useAgentSessionStore.setState({
      sessions: [{ ...session, status: "created", activeRunId: null }],
      refreshDetail: vi.fn(async () => {}),
      refreshSessions: vi.fn(async () => {}),
    });
    mockRunTransport({
      status: "waiting_input",
      activeRunId: "r1",
      pendingResumeToken: "question",
      blockedReason: "Answer needed",
      updatedAt: "",
    });
    await useAgentSessionStore
      .getState()
      .sendSessionMessage("s1", { message: "Task" });
    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "waiting_input",
      activeRunId: "r1",
    });
  });
  it("keeps a cancelled round completed when the terminal event is followed by stream done", async () => {
    useAgentSessionStore.setState({
      sessions: [{ ...session, status: "created", activeRunId: null }],
      refreshDetail: vi.fn(async () => {}),
      refreshSessions: vi.fn(async () => {}),
    });
    mockRunTransport({
      status: "completed",
      activeRunId: null,
      pendingResumeToken: null,
      blockedReason: "User cancelled the requested input.",
      updatedAt: "",
    });
    await useAgentSessionStore
      .getState()
      .sendSessionMessage("s1", { message: "Task" });
    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "completed",
      activeRunId: null,
      blockedReason: "User cancelled the requested input.",
    });
  });
});

describe("durable interaction refresh races", () => {
  it("shows the running state immediately after submitting an answer", async () => {
    const waiting = { ...session, status: "waiting_input" as const, activeRunId: "r1" };
    useAgentSessionStore.setState({
      sessions: [waiting],
      refreshSessions: vi.fn(async () => {}),
    });
    vi.spyOn(agentRuntimeApi, "replyInteraction").mockResolvedValue({
      interaction: { ...interaction, status: "answered" },
    });

    await useAgentSessionStore.getState().replyInteraction("s1", "i1", {
      revision: 1,
      action: "submit",
      answers: {},
    });

    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "running",
      activeRunId: "r1",
    });
  });

  it("ignores an old GET after a reply has committed", async () => {
    let resolve!: (value: { interactions: AgentInteraction[] }) => void;
    vi.spyOn(agentRuntimeApi, "listInteractions").mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    useAgentSessionStore.setState({
      interactionState: {
        sessionId: "s1",
        items: [interaction],
        loading: false,
        error: null,
      },
    });
    const refresh = useAgentSessionStore.getState().refreshInteractions("s1");
    vi.spyOn(agentRuntimeApi, "replyInteraction").mockResolvedValue({
      interaction: { ...interaction, status: "answered" },
    });
    await useAgentSessionStore
      .getState()
      .replyInteraction("s1", "i1", {
        revision: 1,
        action: "submit",
        answers: {},
      });
    resolve({ interactions: [interaction] });
    await refresh;
    expect(
      useAgentSessionStore.getState().interactionState?.items[0].status,
    ).toBe("answered");
  });
  it("does not put one session’s pending requests into a different session", async () => {
    let resolve!: (value: { interactions: AgentInteraction[] }) => void;
    vi.spyOn(agentRuntimeApi, "listInteractions").mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const refresh = useAgentSessionStore.getState().refreshInteractions("s1");
    useAgentSessionStore.setState({
      selectedSessionId: "s2",
      interactionState: null,
    });
    resolve({ interactions: [interaction] });
    await refresh;
    expect(useAgentSessionStore.getState().interactionState).toBeNull();
  });

  it("keeps one card per form when the durable list repeats the same request", async () => {
    useAgentSessionStore.setState({
      sessions: [{ ...session, status: "waiting_input", activeRunId: "r1" }],
    });
    vi.spyOn(agentRuntimeApi, "listInteractions").mockResolvedValue({
      interactions: [interaction, { ...interaction }],
    });

    await useAgentSessionStore.getState().refreshInteractions("s1");

    expect(useAgentSessionStore.getState().interactionState?.items).toHaveLength(
      1,
    );
    expect(
      useAgentSessionStore.getState().interactionState?.items[0].status,
    ).toBe("pending");
  });

  it("keeps the resolved copy of a repeated form", async () => {
    const answered = {
      ...interaction,
      status: "answered" as const,
      response: { revision: 1, action: "submit" as const, answers: {} },
      resolvedAt: "2026-01-01T00:00:10.000Z",
    };
    vi.spyOn(agentRuntimeApi, "listInteractions").mockResolvedValue({
      interactions: [interaction, answered],
    });

    await useAgentSessionStore.getState().refreshInteractions("s1");

    expect(useAgentSessionStore.getState().interactionState?.items).toEqual([
      answered,
    ]);
  });

  it("stops advertising input once no request is pending", async () => {
    useAgentSessionStore.setState({
      sessions: [
        {
          ...session,
          status: "waiting_input",
          activeRunId: "r1",
          pendingResumeToken: "interaction:i1",
          blockedReason: "Clarify scope",
        },
      ],
    });
    vi.spyOn(agentRuntimeApi, "listInteractions").mockResolvedValue({
      interactions: [
        {
          ...interaction,
          status: "answered",
          response: { revision: 1, action: "submit", answers: {} },
          resolvedAt: "2026-01-01T00:00:10.000Z",
        },
      ],
    });

    await useAgentSessionStore.getState().refreshInteractions("s1");

    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "running",
      activeRunId: "r1",
      pendingResumeToken: null,
      blockedReason: null,
    });
  });

  it("keeps a parked row parked while its request is unanswered", async () => {
    useAgentSessionStore.setState({
      sessions: [
        {
          ...session,
          status: "waiting_input",
          activeRunId: "r1",
          blockedReason: "Clarify scope",
        },
      ],
    });
    vi.spyOn(agentRuntimeApi, "listInteractions").mockResolvedValue({
      interactions: [interaction],
    });

    await useAgentSessionStore.getState().refreshInteractions("s1");

    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "waiting_input",
      blockedReason: "Clarify scope",
    });
  });

  it("leaves a cancelled turn to its own terminal status", async () => {
    useAgentSessionStore.setState({
      sessions: [
        {
          ...session,
          status: "waiting_input",
          activeRunId: "r1",
          blockedReason: "Clarify scope",
        },
      ],
    });
    vi.spyOn(agentRuntimeApi, "listInteractions").mockResolvedValue({
      interactions: [
        {
          ...interaction,
          status: "cancelled",
          response: { revision: 1, action: "cancel" },
          resolvedAt: "2026-01-01T00:00:10.000Z",
        },
      ],
    });

    await useAgentSessionStore.getState().refreshInteractions("s1");

    expect(useAgentSessionStore.getState().sessions[0]).toMatchObject({
      status: "waiting_input",
    });
  });
});
