import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "../contracts.js";
import { RunCoordinator } from "../run-coordinator.js";
import { agentRuntimeStore } from "../session-store.js";
import {
  isInteractiveSideChat,
  stopSessionTreeTargets,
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

function running(id: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return session(id, {
    status: "running",
    activeRunId: `run-${id}`,
    ...overrides,
  });
}

const sideChatMetadata = { subagentKind: "side-chat", sideChatReady: true };

describe("side chat stop boundary", () => {
  beforeEach(() => {
    agentRuntimeStore.reset();
  });

  it("keeps the primary root and its delegates but not the side chat beside them", () => {
    const tree = [
      session("primary"),
      session("delegate", { parentSessionId: "primary" }),
      session("side", { parentSessionId: "primary", sessionMetadata: sideChatMetadata }),
      session("side-delegate", { parentSessionId: "side" }),
      session("side-other", { parentSessionId: "primary", sessionMetadata: sideChatMetadata }),
    ];

    expect(stopSessionTreeTargets(tree, "primary").map((item) => item.id)).toEqual([
      "primary",
      "delegate",
    ]);
  });

  it("keeps a side chat when the side chat is the conversation being stopped", () => {
    
    const tree = [
      session("side", { parentSessionId: "primary", sessionMetadata: sideChatMetadata }),
      session("side-delegate", { parentSessionId: "side" }),
    ];

    expect(stopSessionTreeTargets(tree, "side").map((item) => item.id)).toEqual([
      "side",
      "side-delegate",
    ]);
  });

  it("fences the primary's own delegates without touching a running side chat", async () => {
    agentRuntimeStore.createSession(running("primary"));
    agentRuntimeStore.createSession(
      running("side", {
        parentSessionId: "primary",
        sessionMetadata: sideChatMetadata,
      }),
    );
    agentRuntimeStore.createSession(
      running("delegate", { parentSessionId: "primary" }),
    );

    let release: () => void = () => {};
    const confirmed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const interrupt = vi.fn(() => confirmed);
    const coordinator = new RunCoordinator({ interrupt });

    const stopping = coordinator.interrupt("primary", "User stopped run.");
    await vi.waitFor(() => expect(interrupt).toHaveBeenCalled());

    
    expect(
      agentRuntimeStore.getSession("delegate").sessionMetadata?.runtimeControl,
    ).toMatchObject({ state: "stopping" });
    
    const side = agentRuntimeStore.getSession("side");
    expect(isInteractiveSideChat(side)).toBe(true);
    expect(side.sessionMetadata?.runtimeControl ?? null).toBeNull();
    expect(side.status).toBe("running");
    expect(side.activeRunId).toBe("run-side");

    release();
    await stopping;
    expect(
      agentRuntimeStore.getSession("delegate").sessionMetadata?.runtimeControl ?? null,
    ).toBeNull();
    expect(agentRuntimeStore.getSession("side").status).toBe("running");
  });

  it("stops the side chat together with the conversation only when asked", async () => {
    agentRuntimeStore.createSession(running("primary"));
    agentRuntimeStore.createSession(
      running("side", {
        parentSessionId: "primary",
        sessionMetadata: sideChatMetadata,
      }),
    );

    const interrupt = vi.fn(async () => {});
    const coordinator = new RunCoordinator({ interrupt });

    let release: () => void = () => {};
    const confirmed = new Promise<void>((resolve) => {
      release = resolve;
    });
    interrupt.mockImplementation(() => confirmed);
    const archiving = coordinator.interrupt(
      "primary",
      "Session archived by user.",
      undefined,
      undefined,
      { includeSideChats: true },
    );
    await vi.waitFor(() => expect(interrupt).toHaveBeenCalled());
    expect(
      agentRuntimeStore.getSession("side").sessionMetadata?.runtimeControl,
    ).toMatchObject({ state: "stopping" });
    release();
    await archiving;
  });
});
