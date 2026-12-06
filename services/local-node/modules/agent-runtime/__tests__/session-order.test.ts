import { beforeEach, expect, it, vi } from "vitest";
import type { AgentRuntimeMessage, AgentSession } from "../contracts.js";
import { agentRuntimeStore } from "../session-store.js";
import {
  compareSessionsForList,
  compareSessionsForPage,
  sessionListActivityAt,
} from "../session-order.js";

vi.mock("../sidecar/runtime-repository.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sidecar/runtime-repository.js")>()),
  runtimeClient: () => ({}) as never,
  patchRuntime: vi.fn(async () => ({ permissions: [], interactions: [] })),
  persistEntity: vi.fn(async () => {}),
  persistWorkChange: vi.fn(async () => {}),
  seedSession: vi.fn(async () => {}),
}));

function session(id: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "planner",
    status: "completed",
    title: id,
    prompt: id,
    contextSnapshotId: null,
    thinkingMode: "standard",
    permissionRules: [],
    skillIds: [],
    mcpServerIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    activeRunId: null,
    pendingResumeToken: null,
    sessionMetadata: null,
    ...overrides,
  };
}

function message(
  id: string,
  sessionId: string,
  role: "user" | "assistant",
  createdAt: string,
): AgentRuntimeMessage {
  return {
    id,
    sessionId,
    runId: null,
    stepId: null,
    role,
    content: id,
    metadata: {},
    createdAt,
  };
}

beforeEach(() => {
  agentRuntimeStore.reset();
});

it("orders by the newest user message and falls back to creation for history rows", () => {
  const history = session("history", {
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const created = session("created", {
    createdAt: "2026-02-01T00:00:00.000Z",
    updatedAt: "2026-02-01T00:00:00.000Z",
  });
  const busy = session("busy", {
    createdAt: "2026-01-15T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
  });

  expect([history, created, busy].sort(compareSessionsForList).map((s) => s.id)).toEqual([
    "created",
    "busy",
    "history",
  ]);

  const answered = {
    ...history,
    lastUserMessageAt: "2026-10-01T00:00:00.000Z",
  };
  expect(sessionListActivityAt(answered)).toBe("2026-10-01T00:00:00.000Z");
  expect(
    [created, busy, answered].sort(compareSessionsForList).map((s) => s.id),
  ).toEqual(["history", "created", "busy"]);
});

it("uses creation time to break ties between equal user-message stamps", () => {
  const older = session("older", { createdAt: "2026-01-01T00:00:00.000Z" });
  const newer = session("newer", { createdAt: "2026-02-01T00:00:00.000Z" });
  const at = "2026-10-01T00:00:00.000Z";
  const list = [
    { ...older, lastUserMessageAt: at },
    { ...newer, lastUserMessageAt: at },
  ].sort(compareSessionsForList);
  expect(list.map((s) => s.id)).toEqual(["newer", "older"]);
});

it("sorts a row whose list rebuild is still pending without failing the list", () => {
  const dated = session("dated", { createdAt: "2026-01-01T00:00:00.000Z" });
  const pending = { id: "pending", status: "completed" } as AgentSession;
  expect(() => [pending, dated].sort(compareSessionsForList)).not.toThrow();
  expect(
    [pending, dated].sort(compareSessionsForList).map((row) => row.id),
  ).toEqual(["dated", "pending"]);
});

it("keeps pinned rows ahead of a fresher conversation", () => {
  const pinned = session("pinned", {
    sessionMetadata: { pinned: true },
  });
  const fresh = session("fresh", {
    createdAt: "2026-02-01T00:00:00.000Z",
    lastUserMessageAt: "2026-10-01T00:00:00.000Z",
  });
  expect([fresh, pinned].sort(compareSessionsForPage).map((s) => s.id)).toEqual([
    "pinned",
    "fresh",
  ]);
});

it("records the user's message as the row position and ignores assistant activity", () => {
  agentRuntimeStore.createSession(session("older"));
  agentRuntimeStore.createSession(
    session("newer", {
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    }),
  );
  const ids = () =>
    agentRuntimeStore.listSessions({ projectId: "p1" }).map((s) => s.id);
  expect(ids()).toEqual(["newer", "older"]);

  
  agentRuntimeStore.updateSession("older", {
    updatedAt: "2026-09-01T00:00:00.000Z",
  });
  expect(ids()).toEqual(["newer", "older"]);

  
  agentRuntimeStore.appendMessage(
    message("m1", "older", "user", "2026-10-01T00:00:00.000Z"),
  );
  expect(agentRuntimeStore.getSession("older").lastUserMessageAt).toBe(
    "2026-10-01T00:00:00.000Z",
  );
  expect(ids()).toEqual(["older", "newer"]);

  
  agentRuntimeStore.appendMessage(
    message("m2", "newer", "assistant", "2026-11-01T00:00:00.000Z"),
  );
  expect(agentRuntimeStore.getSession("newer").lastUserMessageAt).toBeUndefined();
  expect(ids()).toEqual(["older", "newer"]);
});

it("never rewinds the position when an older message is projected late", () => {
  agentRuntimeStore.createSession(
    session("s1", { lastUserMessageAt: "2026-10-02T00:00:00.000Z" }),
  );
  agentRuntimeStore.appendMessage(
    message("late", "s1", "user", "2026-10-01T00:00:00.000Z"),
  );
  expect(agentRuntimeStore.getSession("s1").lastUserMessageAt).toBe(
    "2026-10-02T00:00:00.000Z",
  );
});
