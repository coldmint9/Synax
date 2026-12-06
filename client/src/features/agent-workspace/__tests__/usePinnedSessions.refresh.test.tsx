import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  agentRuntimeApi,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import { usePinnedSessions } from "../usePinnedSessions";
import { writeSessionPinned } from "../sessionPin";


vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: () => () => {},
}));

function makeSession(overrides: Partial<AgentSession>): AgentSession {
  return {
    id: "s1",
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "goal",
    status: "completed",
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
    sessionMetadata: { pinned: true },
    ...overrides,
  };
}

const first = makeSession({ id: "kept-a", createdAt: "2026-01-01T00:00:00Z" });
const second = makeSession({ id: "kept-b", createdAt: "2026-02-01T00:00:00Z" });

beforeEach(() => vi.restoreAllMocks());

describe("pinned seat refresh", () => {
  it("shows a conversation pinned inside a workspace without waiting for an event", async () => {
    vi.spyOn(agentRuntimeApi, "listSessions")
      .mockResolvedValueOnce({ items: [first], totalCount: 1 } as never)
      .mockResolvedValue({ items: [second, first], totalCount: 2 } as never);
    vi.spyOn(agentRuntimeApi, "setSessionPinned").mockResolvedValue({
      session: second,
    });

    const { result } = renderHook(() => usePinnedSessions(["p1"], "sessions"));
    await waitFor(() =>
      expect(result.current.sessions.map((row) => row.id)).toEqual(["kept-a"]),
    );

    await act(async () => {
      await writeSessionPinned(second.id, true);
    });

    await waitFor(
      () =>
        expect(result.current.sessions.map((row) => row.id)).toEqual([
          "kept-b",
          "kept-a",
        ]),
      { timeout: 4000 },
    );
  });
});
