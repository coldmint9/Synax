import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "../contracts.js";
import { RunCoordinator } from "../run-coordinator.js";
import { agentRuntimeStore } from "../session-store.js";
import { resolveExecutionAuthority } from "../session-authority-policy.js";
import { parentStillNeedsChild } from "../auto-resume/contracts.js";
import {
  sessionStopTargets,
  SUBAGENT_LIFECYCLE_METADATA_KEY,
} from "../side-chat-contract.js";

vi.mock("../sidecar/runtime-repository.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sidecar/runtime-repository.js")>()),
  runtimeClient: () => ({}) as never,
  patchRuntime: vi.fn(async () => ({ permissions: [], interactions: [] })),
  persistEntity: vi.fn(async () => {}),
  persistWorkChange: vi.fn(async () => {}),
  seedSession: vi.fn(async () => {}),
}));
vi.mock("../sidecar/runtime-facade.js", () => ({
  runtimeFacade: { controlCommand: vi.fn(async () => ({ ok: true })) },
}));

function session(id: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "planner",
    status: "running",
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
    activeRunId: `run-${id}`,
    pendingResumeToken: null,
    sessionMetadata: null,
    ...overrides,
  };
}

const independent = { [SUBAGENT_LIFECYCLE_METADATA_KEY]: "independent" };

describe("independent subagent lifecycle", () => {
  beforeEach(() => agentRuntimeStore.reset());

  it("leaves independent subagents and their subtree out of a turn stop", () => {
    const tree = [
      session("primary"),
      session("owned", { parentSessionId: "primary" }),
      session("free", { parentSessionId: "primary", sessionMetadata: independent }),
      session("free-child", { parentSessionId: "free" }),
    ];
    expect(sessionStopTargets(tree, "primary").map((item) => item.id)).toEqual(["primary", "owned"]);
    
    expect(sessionStopTargets(tree, "primary", { includeSideChats: true }).map((item) => item.id))
      .toEqual(["primary", "owned", "free", "free-child"]);
    
    expect(sessionStopTargets(tree.slice(2), "free").map((item) => item.id)).toEqual(["free", "free-child"]);
  });

  it("keeps an independent subagent running when its parent is stopped", async () => {
    agentRuntimeStore.createSession(session("primary"));
    agentRuntimeStore.createSession(session("free", { parentSessionId: "primary", sessionMetadata: independent }));
    agentRuntimeStore.createSession(session("owned", { parentSessionId: "primary" }));
    const interrupt = vi.fn(async () => {});
    const coordinator = new RunCoordinator({ interrupt });

    await coordinator.interrupt("primary", "User stopped run.");

    expect(agentRuntimeStore.getSession("free").sessionMetadata?.runtimeControl ?? null).toBeNull();
    expect(agentRuntimeStore.getSession("free").status).toBe("running");
  });

  it("keeps execution authority while the parent is paused", () => {
    agentRuntimeStore.createSession(session("primary", { status: "interrupted", activeRunId: null,
      sessionMetadata: { manualStop: { at: "now", reason: "Stopped by user." } } }));
    agentRuntimeStore.createSession(session("free", { parentSessionId: "primary", sessionMetadata: independent }));
    agentRuntimeStore.createSession(session("owned", { parentSessionId: "primary" }));

    expect(resolveExecutionAuthority(agentRuntimeStore.getSession("free"))).toMatchObject({ authorized: true, source: "independent" });
    expect(resolveExecutionAuthority(agentRuntimeStore.getSession("owned")).authorized).toBe(false);
  });

  it("loses authority once the subagent itself is stopped", () => {
    agentRuntimeStore.createSession(session("primary", { status: "interrupted", activeRunId: null }));
    agentRuntimeStore.createSession(session("free", { parentSessionId: "primary",
      sessionMetadata: { ...independent, manualStop: { at: "now", reason: "Stopped by user." } } }));

    expect(resolveExecutionAuthority(agentRuntimeStore.getSession("free")).authorized).toBe(false);
  });

  it("is still wanted by a stopped parent, but not an archived one", () => {
    const child = session("free", { parentSessionId: "primary", sessionMetadata: independent });
    const stopped = session("primary", { status: "cancelled", sessionMetadata: { manualStop: { at: "now" } } });
    expect(parentStillNeedsChild(stopped, child)).toBe(true);
    expect(parentStillNeedsChild(stopped)).toBe(false);
    expect(parentStillNeedsChild(session("primary", { sessionMetadata: { archivedAt: "now" } }), child)).toBe(false);
  });
});
