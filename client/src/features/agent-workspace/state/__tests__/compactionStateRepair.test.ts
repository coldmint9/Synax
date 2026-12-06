import { beforeEach, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type AgentRuntimeMessage,
  type AgentSession,
} from "../../../../adapters/transport/agentRuntime";
import {
  useAgentSessionStore as store,
  type SessionDetailCacheEntry,
} from "../agentSessionStore";
import { compactionRowState } from "../../sessionCompaction";

vi.mock("../../../../adapters/transport/sessionLiveClient", () => ({
  ensureSessionLiveSubscription: vi.fn(),
  releaseSessionLiveSubscription: vi.fn(),
}));

const running = {
  id: "cmp",
  status: "running",
  startedAt: "2026-01-01T00:00:00Z",
  requestId: null,
};

function session(
  id: string,
  contextCompaction: unknown,
  status: AgentSession["status"] = "completed",
): AgentSession {
  return {
    id,
    projectId: "p",
    status,
    activeRunId: null,
    sessionMetadata: { contextCompaction },
  } as AgentSession;
}


function compactionRow(
  status: "running" | "completed",
): AgentRuntimeMessage {
  return {
    id: "context:run_cmp",
    sessionId: "stale",
    runId: "run_cmp",
    stepId: "stp_cmp",
    role: "system",
    content: status === "running" ? "正在压缩上下文" : "上下文已压缩",
    createdAt: "2026-01-01T00:00:00Z",
    metadata: {
      source: "context_compaction",
      contextCompaction: { ...running, id: "context:run_cmp", status },
    },
  } as AgentRuntimeMessage;
}

const page = (
  messages: AgentRuntimeMessage[] = [],
): SessionDetailCacheEntry => ({
  cachedAt: Date.now(),
  runs: [],
  steps: [],
  messages,
  toolCalls: [],
  events: [],
  permissions: [],
  sessionStats: null,
  sessionTodos: [],
  sessionInvocationUsage: null,
  historyWindow: {
    revision: 1,
    epoch: 1,
    hasEarlier: false,
    latest: true,
    detailsTruncated: false,
    syncCursor: "history-1",
  },
});

const compactionOf = (id: string) =>
  store.getState().sessions.find((item) => item.id === id)?.sessionMetadata
    ?.contextCompaction ?? null;

beforeEach(() => {
  vi.restoreAllMocks();
  store.setState({
    ...store.getInitialState(),
    projectId: "p",
    sessions: [session("stale", running), session("settled", null)],
    selectedSessionId: null,
    sessionDetailCache: { stale: page(), settled: page() },
    refreshDetail: vi.fn(async () => {}),
    loadInputQueue: vi.fn(async () => {}),
  });
});

it("settles the stale compaction bar when the session is selected again", async () => {
  const summary = vi
    .spyOn(agentRuntimeApi, "getSessionSummary")
    .mockResolvedValue({ session: session("stale", null) });
  store.setState({ contextCompactionNotice: { status: "running" } });

  
  store.getState().openPanel("stale");
  expect(summary).toHaveBeenCalledWith("stale", { silent: true });
  await vi.waitFor(() => expect(compactionOf("stale")).toBeNull());
  expect(store.getState().contextCompactionNotice).toBeNull();
});

it("asks nothing for a row that never claimed a compaction", () => {
  const summary = vi.spyOn(agentRuntimeApi, "getSessionSummary");
  store.getState().openPanel("settled");
  expect(summary).not.toHaveBeenCalled();
});

it("keeps the bar while the server still reports the compaction running", async () => {
  const summary = vi
    .spyOn(agentRuntimeApi, "getSessionSummary")
    .mockResolvedValue({ session: session("stale", running) });

  store.getState().openPanel("stale");
  await vi.waitFor(() => expect(summary).toHaveBeenCalled());
  expect(compactionOf("stale")).toMatchObject({ status: "running" });
});

it("projects the first progress event to the session and keeps the cached transcript monotonic", () => {
  store.setState({
    selectedSessionId: "stale", sessions: [session("stale", undefined)],
    sessionDetailCache: { stale: { ...page(), timelineMessages: [] } },
  });
  const send = (status: "running" | "completed", progress: number) => {
    const message = compactionRow(status);
    const state = { ...compactionRowState(message)!, progress, compacted: false };
    message.metadata = { ...message.metadata, contextCompaction: state };
    store.getState().applyLiveEvent({ type: "context_compaction_state", state, message }, "stale");
  };
  send("running", 40);
  expect(compactionOf("stale")).toMatchObject({ status: "running" });
  expect(store.getState().contextCompactionNotice).toMatchObject({ status: "running", progress: 40 });
  send("running", 2);
  expect(store.getState().contextCompactionNotice).toMatchObject({ progress: 40 });
  send("completed", 100);
  send("running", 75);
  const current = store.getState();
  expect(current.contextCompactionNotice).toMatchObject({ status: "completed", compacted: false });
  expect(compactionRowState(current.messages[0])).toMatchObject({ status: "completed" });
  expect(current.sessionDetailCache.stale.timelineMessages?.[0].metadata?.contextCompaction)
    .toMatchObject({ status: "completed" });
});

it("keeps a live terminal state when an earlier summary read returns running", async () => {
  const message = compactionRow("running");
  const runningState = compactionRowState(message)!;
  const response = Promise.withResolvers<{ session: AgentSession }>();
  vi.spyOn(agentRuntimeApi, "getSessionSummary").mockReturnValue(response.promise);
  store.setState({
    selectedSessionId: "stale", sessions: [session("stale", runningState)], messages: [message],
  });
  const refresh = store.getState().refreshCompactionState("stale");
  const terminal = compactionRow("completed");
  store.getState().applyLiveEvent({
    type: "context_compaction_state", state: compactionRowState(terminal)!, message: terminal,
  }, "stale");
  response.resolve({ session: session("stale", runningState) });
  await refresh;
  expect(compactionOf("stale")).toMatchObject({ status: "completed" });
});

it("stops painting a compaction row the host already settled", async () => {
  vi.spyOn(agentRuntimeApi, "getSessionSummary").mockResolvedValue({
    session: session("stale", null),
  });
  const refreshDetail = vi.fn(async () => {});
  store.setState({
    selectedSessionId: "stale",
    contextCompactionNotice: { status: "running" },
    messages: [compactionRow("running")],
    refreshDetail,
  });

  await store.getState().refreshCompactionState("stale");

  
  expect(store.getState().messages).toEqual([]);
  expect(store.getState().contextCompactionNotice).toBeNull();
  
  expect(store.getState().sessionDetailCache.stale.invalidated).toBe(true);
  expect(refreshDetail).toHaveBeenCalled();
  expect(compactionOf("stale")).toBeNull();
});

it("heals a transcript row even when the row metadata is already clean", async () => {
  const summary = vi.spyOn(agentRuntimeApi, "getSessionSummary").mockResolvedValue({
    session: session("settled", null),
  });
  store.setState({
    sessions: [session("stale", running), session("settled", null)],
    sessionDetailCache: {
      stale: page(),
      settled: page([compactionRow("running")]),
    },
  });

  
  store.getState().openPanel("settled");
  await vi.waitFor(() => expect(summary).toHaveBeenCalledWith("settled", { silent: true }));
  await vi.waitFor(() =>
    expect(
      store.getState().sessionDetailCache.settled.messages,
    ).toEqual([]),
  );
});

it("leaves a running session's own compaction alone", async () => {
  const summary = vi.spyOn(agentRuntimeApi, "getSessionSummary");
  store.setState({
    sessions: [session("live", running, "running")],
    selectedSessionId: "live",
    messages: [compactionRow("running")],
  });

  await store.getState().refreshCompactionState("live");
  expect(summary).not.toHaveBeenCalled();
  expect(store.getState().messages).toHaveLength(1);
});

it("settles the transcript from a list read that dropped the bar", async () => {
  const list = vi.spyOn(agentRuntimeApi, "listSessions").mockResolvedValue({
    items: [session("stale", undefined)],
    totalCount: 1,
  } as never);
  const refreshDetail = vi.fn(async () => {});
  store.setState({
    selectedSessionId: "stale",
    messages: [compactionRow("running")],
    refreshDetail,
  });

  
  await store.getState().refreshSessions();

  expect(list).toHaveBeenCalled();
  expect(
    store.getState().sessions[0].sessionMetadata?.contextCompaction,
  ).toBeUndefined();
  expect(store.getState().messages).toEqual([]);
  expect(refreshDetail).toHaveBeenCalled();
});
