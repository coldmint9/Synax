import { describe, expect, it } from "vitest";
import type { AgentSession } from "../contracts.js";
import {
  filterInactiveArchiveCandidates,
  isSessionActive,
  planInactiveArchive,
} from "../inactive-session-archive.js";

const HOUR = 60 * 60 * 1000;

function session(overrides: Partial<AgentSession> & { id: string }): AgentSession {
  const at = new Date(Date.parse("2026-11-01T00:00:00.000Z")).toISOString();
  return {
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title: overrides.id,
    prompt: "",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: at,
    updatedAt: at,
    lastUserMessageAt: at,
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    permissionRules: [],
    ...overrides,
  } as AgentSession;
}

const neverActive = () => false;

describe("inactive session archive plan", () => {
  it("keeps idle roots and skips busy ones", () => {
    const sessions = [
      session({ id: "idle" }),
      session({ id: "running", status: "running" }),
      session({ id: "waiting", status: "waiting_permission" }),
    ];
    const plan = planInactiveArchive(sessions, neverActive);
    expect(plan.map((item) => item.root.id)).toEqual(["idle"]);
  });

  it("archives a whole subtree but never a root with a busy descendant", () => {
    const sessions = [
      session({ id: "parent" }),
      session({ id: "child", parentSessionId: "parent" }),
      session({ id: "delegating" }),
      session({ id: "busy-child", parentSessionId: "delegating", status: "running" }),
    ];
    const plan = planInactiveArchive(sessions, neverActive);
    expect(plan).toHaveLength(1);
    expect(plan[0].root.id).toBe("parent");
    expect(plan[0].sessionIds).toEqual(["parent", "child"]);
  });

  it("treats a live run and control metadata as activity to protect", () => {
    const guarded = session({
      id: "guarded",
      sessionMetadata: { runtimeControl: { state: "stopping" } },
    });
    expect(isSessionActive(guarded, neverActive)).toBe(true);
    expect(isSessionActive(session({ id: "plain" }), (id) => id === "plain")).toBe(true);
  });

  it("narrows by range and by the confirmed root ids", () => {
    const base = Date.parse("2026-11-10T09:00:00.000Z");
    const sessions = [
      session({ id: "newer", lastUserMessageAt: new Date(base).toISOString() }),
      session({ id: "older", lastUserMessageAt: new Date(base - 10 * HOUR).toISOString() }),
      session({ id: "oldest", lastUserMessageAt: new Date(base - 40 * HOUR).toISOString() }),
    ];
    const candidates = planInactiveArchive(sessions, neverActive);
    expect(candidates.map((item) => item.root.id)).toEqual(["newer", "older", "oldest"]);

    const before = new Date(base - 5 * HOUR).toISOString();
    expect(
      filterInactiveArchiveCandidates(candidates, { before }).map((item) => item.root.id),
    ).toEqual(["older", "oldest"]);

    const after = new Date(base - 30 * HOUR).toISOString();
    expect(
      filterInactiveArchiveCandidates(candidates, { after, before }).map((item) => item.root.id),
    ).toEqual(["older"]);

    expect(
      filterInactiveArchiveCandidates(candidates, { sessionIds: ["oldest", "newer"] }).map(
        (item) => item.root.id,
      ),
    ).toEqual(["newer", "oldest"]);
  });
});
