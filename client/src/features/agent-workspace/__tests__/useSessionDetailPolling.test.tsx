import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { pollerCount, resetPollers } from "../../../shared/core/scheduler";
import { useApiConnectivityStore } from "../../../shared/lib/apiConnectivity";
import {
  agentRuntimeApi as api,
  type AgentSession,
  type AgentSessionStatus,
  type SessionStats,
} from "../../../adapters/transport/agentRuntime";
import { useAgentSessionStore as store } from "../state/agentSessionStore";
import {
  useSessionDetailPolling,
  ACTIVE_SESSION_POLL_MS as POLL_MS,
} from "../useSessionDetailPolling";

function makeSession(id: string, status: AgentSessionStatus): AgentSession {
  return {
    id,
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "goal",
    status,
    title: null,
    prompt: "test",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    sessionMetadata: null,
  };
}

const stats = (): SessionStats =>
  ({
    status: "running",
    runningDuration: 1000,
    tokenUsage: { input: 1, output: 1, total: 2 },
    contextLimit: 1000,
    contextUsedPercent: 0,
    toolCallCount: 0,
    activeSubAgentCount: 0,
  }) as SessionStats;

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => state === "hidden",
  });
}

function dispatchVisibility(state: DocumentVisibilityState) {
  setVisibility(state);
  document.dispatchEvent(new Event("visibilitychange"));
}


let serverStatus: AgentSessionStatus = "running";





let sessionId = "s1";
let sessionSeq = 0;

function primeStore(status: AgentSessionStatus = "running") {
  serverStatus = status;
  store.setState({
    ...store.getInitialState(),
    projectId: "p1",
    panelOpen: true,
    selectedSessionId: sessionId,
    sessions: [makeSession(sessionId, status)],
  });
}


async function flush() {
  await act(async () => {});
}

beforeEach(() => {
  vi.useFakeTimers();
  resetPollers();
  sessionId = `s${++sessionSeq}`;
  setVisibility("visible");
  useApiConnectivityStore.setState({ apiReachable: "reachable" });
  vi.spyOn(api, "getSessionSummary").mockImplementation(async () => ({
    session: makeSession(sessionId, serverStatus),
  }));
  vi.spyOn(api, "getSessionStats").mockResolvedValue(stats());
  vi.spyOn(api, "getSessionTodos").mockResolvedValue({ items: [] });
  vi.spyOn(api, "getSessionInvocationUsage").mockResolvedValue({
    items: [],
    totalCalls: 0,
  });
  for (const key of [
    "listSessionSteps",
    "listRuns",
    "listEvents",
    "listMessages",
    "listToolCalls",
    "listPermissions",
  ] as const) {
    vi.spyOn(api, key).mockResolvedValue({ items: [] });
  }
  primeStore();
});

afterEach(() => {
  
  act(() => {
    store.setState(store.getInitialState());
    useApiConnectivityStore.setState({ apiReachable: "unknown" });
  });
  resetPollers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useSessionDetailPolling", () => {
  it("refreshes the open session row and detail immediately on activation", async () => {
    renderHook(() => useSessionDetailPolling());
    await flush();

    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);
    expect(api.getSessionStats).toHaveBeenCalledTimes(1);
    expect(api.listPermissions).toHaveBeenCalledTimes(1);
  });

  it("refreshes again on each interval", async () => {
    renderHook(() => useSessionDetailPolling());
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(3);
  });

  it("does not reload transcript detail when switching back to a cached running session", async () => {
    const cached = {
      runs: [], steps: [], events: [], messages: [], toolCalls: [], permissions: [],
      sessionStats: null, sessionTodos: [], sessionInvocationUsage: null,
      cachedAt: Date.now(), invalidated: false,
    } as never;
    store.setState({ sessionDetailCache: { [sessionId]: cached } });
    renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);
    expect(api.listSessionSteps).not.toHaveBeenCalled();
    expect(api.listMessages).not.toHaveBeenCalled();
    expect(api.getSessionStats).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(2);
    expect(api.listMessages).not.toHaveBeenCalled();
  });

  it("does not start a new cycle while the awaited refresh is still in flight", async () => {
    let resolveList!: (value: { session: AgentSession }) => void;
    vi.mocked(api.getSessionSummary).mockReturnValueOnce(
      new Promise((r) => {
        resolveList = r;
      }),
    );

    renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);

    
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);
    expect(api.getSessionStats).toHaveBeenCalledTimes(1);

    resolveList({ session: makeSession(sessionId, "running") });
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(2);
  });

  it("pauses while the document is hidden and refreshes immediately when visible again", async () => {
    renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);

    act(() => {
      dispatchVisibility("hidden");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    });
    await flush();
    
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);
    expect(api.getSessionStats).toHaveBeenCalledTimes(1);
    
    expect(pollerCount()).toBe(1);

    act(() => {
      dispatchVisibility("visible");
    });
    await flush();
    
    expect(api.getSessionSummary).toHaveBeenCalledTimes(2);
    expect(api.getSessionStats).toHaveBeenCalledTimes(2);

    
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(3);
  });

  it("performs no network work when mounted while the document is hidden", async () => {
    setVisibility("hidden");
    renderHook(() => useSessionDetailPolling());
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    });
    await flush();
    expect(api.getSessionSummary).not.toHaveBeenCalled();
    expect(api.getSessionStats).not.toHaveBeenCalled();

    act(() => {
      dispatchVisibility("visible");
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);
  });

  it("stops once the session reaches a terminal status, keeping the final refresh", async () => {
    renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);
    expect(pollerCount()).toBe(1);

    serverStatus = "completed";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await flush();
    
    expect(api.getSessionSummary).toHaveBeenCalledTimes(2);
    expect(api.getSessionStats).toHaveBeenCalledTimes(2);
    
    expect(pollerCount()).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(2);
    expect(api.getSessionStats).toHaveBeenCalledTimes(2);
  });

  it("keeps polling profiles while permission replies arrive through the live stream", async () => {
    primeStore("waiting_permission");
    renderHook(() => useSessionDetailPolling());
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    });
    await flush();
    expect(api.listPermissions).toHaveBeenCalledTimes(1);
    expect(api.getSessionStats).toHaveBeenCalledTimes(3);
    expect(api.getSessionSummary).toHaveBeenCalledTimes(3);
  });

  it("does not poll without an open panel, an active selection or a reachable API", async () => {
    store.setState({ panelOpen: false });
    const closed = renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.getSessionSummary).not.toHaveBeenCalled();
    expect(pollerCount()).toBe(0);
    closed.unmount();

    primeStore("completed");
    const idle = renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.getSessionSummary).not.toHaveBeenCalled();
    expect(pollerCount()).toBe(0);
    idle.unmount();

    primeStore("running");
    useApiConnectivityStore.setState({ apiReachable: "unreachable" });
    renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.getSessionSummary).not.toHaveBeenCalled();
    expect(pollerCount()).toBe(0);
  });

  it("releases the poller when the panel closes", async () => {
    renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);
    expect(pollerCount()).toBe(1);

    act(() => {
      store.setState({ panelOpen: false });
    });
    await flush();
    expect(pollerCount()).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);
  });

  it("stops scheduling after unmount", async () => {
    const { unmount } = renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);

    unmount();
    expect(pollerCount()).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(1);
  });

  


  it("joins the detached transcript instead of issuing an overlapping request", async () => {
    let resolveRuns!: (value: { items: never[] }) => void;
    vi.mocked(api.listRuns).mockReturnValueOnce(
      new Promise((r) => {
        resolveRuns = r;
      }),
    );

    renderHook(() => useSessionDetailPolling());
    await flush();
    expect(api.listRuns).toHaveBeenCalledTimes(1);

    
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await flush();
    expect(api.getSessionSummary).toHaveBeenCalledTimes(2);
    expect(api.listRuns).toHaveBeenCalledTimes(1);

    resolveRuns({ items: [] });
    await flush();
  });
});

it("shares one poller between consumers and keeps it alive until the last unmount", async () => {
  const first = renderHook(() => useSessionDetailPolling());
  const second = renderHook(() => useSessionDetailPolling());
  await flush();
  expect(api.getSessionStats).toHaveBeenCalledTimes(1);
  expect(pollerCount()).toBe(1);
  first.unmount();
  expect(pollerCount()).toBe(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(POLL_MS);
  });
  expect(api.getSessionStats).toHaveBeenCalledTimes(2);
  second.unmount();
  expect(pollerCount()).toBe(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
  });
  expect(api.getSessionStats).toHaveBeenCalledTimes(2);
});
