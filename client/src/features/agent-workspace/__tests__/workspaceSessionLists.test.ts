import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import {
  peekSessionList,
  resetSessionListCache,
} from "../state/sessionListCache";
import { loadWorkspaceSessions } from "../state/workspaceSessionLists";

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

function row(id: string): AgentSession {
  return {
    id,
    projectId: "beta",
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

beforeEach(() => {
  resetSessionListCache();
  vi.mocked(agentRuntimeApi.listSessions).mockReset();
});

afterEach(() => {
  resetSessionListCache();
});

describe("workspace session lists", () => {
  it("reads one page per workspace and remembers it for the rail", async () => {
    vi.mocked(agentRuntimeApi.listSessions).mockResolvedValue({
      items: [row("b1")],
      totalCount: 1,
      countByStatus: {},
    });

    await Promise.all([
      loadWorkspaceSessions("beta"),
      loadWorkspaceSessions("beta"),
    ]);

    
    expect(agentRuntimeApi.listSessions).toHaveBeenCalledTimes(1);
    expect(peekSessionList("beta")?.sessions.map((session) => session.id)).toEqual([
      "b1",
    ]);
    expect(peekSessionList("beta")?.total).toBe(1);
  });

  it("appends a later page without duplicating rows", async () => {
    vi.mocked(agentRuntimeApi.listSessions)
      .mockResolvedValueOnce({
        items: [row("b1")],
        totalCount: 2,
        countByStatus: {},
      })
      .mockResolvedValueOnce({
        items: [row("b1"), row("b2")],
        totalCount: 2,
        countByStatus: {},
      });

    await loadWorkspaceSessions("beta");
    await loadWorkspaceSessions("beta", 1);

    expect(peekSessionList("beta")?.sessions.map((session) => session.id)).toEqual([
      "b1",
      "b2",
    ]);
    expect(peekSessionList("beta")?.offset).toBe(2);
  });

  it("leaves no snapshot behind when the read fails", async () => {
    vi.mocked(agentRuntimeApi.listSessions).mockRejectedValue(
      new Error("runtime offline"),
    );

    await expect(loadWorkspaceSessions("beta")).rejects.toThrow("runtime offline");
    expect(peekSessionList("beta")).toBeNull();
  });
});
