import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "../../contracts.js";

const mocks = vi.hoisted(() => ({
  sessions: new Map<string, AgentSession>(),
  submitAsync: vi.fn(async (..._args: unknown[]) => ({ run: { id: "run" }, reused: false })),
  runChild: vi.fn(async (..._args: unknown[]) => ({ status: "completed" })),
}));

vi.mock("../../run-coordinator.js", () => ({
  runCoordinator: { submitAsync: mocks.submitAsync },
}));
vi.mock("../../backends/backend-binding.js", () => ({
  resolveSessionBackend: () => ({ id: "native" }),
}));
vi.mock("../../session-store.js", () => ({
  agentRuntimeStore: {
    getSession: (id: string) => mocks.sessions.get(id),
    tryGetSession: (id: string) => mocks.sessions.get(id),
  },
}));
vi.mock("../../subagent-orchestrator.js", () => ({
  runChildToCompletion: mocks.runChild,
}));
vi.mock("../../profile-service.js", () => ({
  profileService: { getForSession: () => ({ executionHost: "local" }) },
}));
vi.mock("../../runtime-bus-bridge.js", () => ({ emitRuntimeBusEvent: vi.fn() }));
vi.mock("../../../../infrastructure/llm-runtime/provider-check.js", () => ({
  assertLlmProviderConfigured: vi.fn(),
}));


const { resumeSession } = await import("../index.js");

function session(id: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    projectId: "project-1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "interrupted",
    title: id,
    prompt: id,
    contextSnapshotId: null,
    thinkingMode: "standard",
    permissionRules: [],
    createdAt: "2026-11-18T10:00:00.000Z",
    updatedAt: "2026-11-18T11:00:00.000Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    mcpServerIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    sessionMetadata: null,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.sessions.clear();
  mocks.submitAsync.mockClear();
  mocks.runChild.mockClear();
});

describe("auto-resume routing", () => {
  it("continues a resting session with an unattended bare continue", async () => {
    
    
    mocks.sessions.set("s1", session("s1"));

    await resumeSession("s1");

    expect(mocks.submitAsync).toHaveBeenCalledTimes(1);
    const [sessionId, input, requestId, mode, options] = mocks.submitAsync.mock.calls[0];
    expect(sessionId).toBe("s1");
    expect(input).toEqual({});
    expect(mode).toBe("continue");
    expect(requestId).toMatch(/^auto-resume:s1:/);
    
    
    expect(options).toEqual({ unattended: true });
  });

  it("starts a new turn instead of continuing the run the engine already settled", async () => {
    mocks.sessions.set("s1", session("s1", { status: "interrupted", activeRunId: null }));

    await resumeSession("s1");
    await resumeSession("s1");

    expect(mocks.submitAsync.mock.calls.map((call) => call[3])).toEqual(["continue", "continue"]);
    const requestIds = mocks.submitAsync.mock.calls.map((call) => call[2]);
    expect(new Set(requestIds).size).toBe(2);
  });
});
