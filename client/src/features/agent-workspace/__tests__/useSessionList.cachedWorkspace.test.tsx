import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import {
  agentRuntimeApi,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import {
  resetWorkspaceSessionCache,
  useAgentSessionStore,
} from "../state/agentSessionStore";
import {
  rememberSessionList,
  updateSessionListRows,
} from "../state/sessionListCache";
import { useSessionList } from "../useSessionList";

vi.mock("../../../adapters/transport/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../adapters/transport/agentRuntime")
  >()),
  agentRuntimeApi: {
    ...(await importOriginal<
      typeof import("../../../adapters/transport/agentRuntime")
    >()).agentRuntimeApi,
    listSessions: vi.fn(),
  },
}));

function row(id: string, projectId: string): AgentSession {
  return {
    id,
    projectId,
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title: id,
    prompt: id,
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
    sessionMetadata: { mode: "chat", source: "session-page" },
  } as AgentSession;
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>{children}</MemoryRouter>
);

function listedIds(result: { current: ReturnType<typeof useSessionList> }) {
  return result.current.groups.flatMap((group) =>
    group.sessions.map((node) => node.session.id),
  );
}

describe("useSessionList across workspaces", () => {
  beforeEach(() => {
    resetWorkspaceSessionCache();
    useAgentSessionStore.setState(useAgentSessionStore.getInitialState());
  });

  afterEach(() => {
    
    act(() => {
      resetWorkspaceSessionCache();
      useAgentSessionStore.setState(useAgentSessionStore.getInitialState());
    });
  });

  it("paints the route workspace's remembered rows before the store binds it", () => {
    
    useAgentSessionStore.setState({
      projectId: "alpha",
      sessions: [row("a1", "alpha")],
      sessionListTotal: 1,
      sessionListOffset: 1,
      sessionListLoadedAt: Date.now(),
    });
    rememberSessionList("beta", {
      sessions: [row("b1", "beta")],
      total: 1,
      offset: 1,
      loadedAt: Date.now(),
    });

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "beta"),
      { wrapper },
    );

    expect(result.current.isProjectReady).toBe(false);
    expect(listedIds(result)).toEqual(["b1"]);
    
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("keeps the loading state for a workspace with no snapshot yet", () => {
    useAgentSessionStore.setState({
      projectId: "alpha",
      sessions: [row("a1", "alpha")],
    });

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "beta"),
      { wrapper },
    );

    expect(listedIds(result)).toEqual([]);
    expect(result.current.isLoading).toBe(true);
  });

  it("reads a workspace the store is not bound to instead of showing it empty", async () => {
    useAgentSessionStore.setState({
      projectId: "alpha",
      sessions: [row("a1", "alpha")],
    });
    vi.mocked(agentRuntimeApi.listSessions).mockResolvedValue({
      items: [row("b1", "beta")],
      totalCount: 1,
      countByStatus: {},
    });

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "beta"),
      { wrapper },
    );
    await act(async () => {
      await result.current.ensureLoaded();
    });

    
    expect(agentRuntimeApi.listSessions).toHaveBeenCalledWith({
      projectId: "beta",
      limit: 30,
      offset: 0,
    });
    expect(listedIds(result)).toEqual(["b1"]);
    expect(result.current.isLoading).toBe(false);
  });

  it("repaints a workspace's rows when the shared list cache patches them", async () => {
    useAgentSessionStore.setState({
      projectId: "alpha",
      sessions: [row("a1", "alpha")],
    });
    vi.mocked(agentRuntimeApi.listSessions).mockResolvedValue({
      items: [row("b1", "beta")],
      totalCount: 1,
      countByStatus: {},
    });
    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "beta"),
      { wrapper },
    );
    await act(async () => {
      await result.current.ensureLoaded();
    });

    act(() => {
      updateSessionListRows((session) =>
        session.id === "b1" ? { ...session, title: "renamed live" } : session,
      );
    });

    const titles = result.current.groups.flatMap((group) =>
      group.sessions.map((node) => node.session.title),
    );
    expect(titles).toEqual(["renamed live"]);
  });
});
