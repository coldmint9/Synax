import { afterEach, expect, it, vi } from "vitest";
import type { PermissionDecision } from "../contracts.js";

const state = vi.hoisted(() => ({
  enabled: true,
  permissions: [] as unknown[],
  interactions: [] as unknown[],
  answerPermission: vi.fn(),
  answerInteraction: vi.fn(),
  snapshot: vi.fn(async () => ({ session: { id: "s_1", status: "running" } })),
  grant: vi.fn(),
}));

vi.mock("../session-engine-lifecycle.js", () => ({
  sessionEngineEnabled: async () => state.enabled,
}));
vi.mock("../sidecar/runtime-facade.js", () => ({
  runtimeFacade: {
    listHistoryObjects: async (_sessionId: string, operation: string) =>
      operation === "list_permissions" ? state.permissions : state.interactions,
    sessionAnswerPermission: state.answerPermission,
    sessionAnswerInteraction: state.answerInteraction,
    uiSnapshotAuthoritative: state.snapshot,
  },
}));
vi.mock("../project-tool-grants.js", () => ({
  grantProjectTool: state.grant,
}));
vi.mock("../session-projection.js", () => ({
  projectSessionState: (session: unknown) => session,
}));

import { RuntimeSidecarError } from "../sidecar/sidecar-client.js";
import {
  answerEngineInteraction,
  answerEnginePermission,
} from "../session-engine-answers.js";

function decision(overrides: Partial<PermissionDecision> = {}): PermissionDecision {
  return {
    id: "pd_1",
    sessionId: "s_1",
    runId: "r_1",
    stepId: null,
    toolCallId: "call_1",
    coarseCategory: "write",
    internalGate: "none",
    action: "ask",
    reason: "writes require approval",
    patterns: ["*"],
    userReply: null,
    createdAt: "2026-11-18T00:00:00.000Z",
    resolvedAt: null,
    resumeToken: "r_1:1:call_1",
    metadata: { engine: "rust", toolId: "bash" },
    ...overrides,
  };
}

afterEach(() => {
  vi.clearAllMocks();
  state.enabled = true;
  state.permissions = [];
  state.interactions = [];
});

it("leaves a legacy Node permission to the existing reply route", async () => {
  
  state.permissions = [decision({ metadata: {} })];

  await expect(
    answerEnginePermission({
      sessionId: "s_1",
      permissionId: "pd_1",
      reply: "once",
    }),
  ).resolves.toBeNull();
  expect(state.answerPermission).not.toHaveBeenCalled();
});

it("asks the engine for an unreadable record and falls back when it holds nothing", async () => {
  
  state.answerPermission.mockRejectedValue(
    new RuntimeSidecarError({
      type: "error",
      code: "PERMISSION_NOT_PENDING",
      message: "nothing parked",
    }),
  );

  await expect(
    answerEnginePermission({
      sessionId: "s_1",
      permissionId: "pd_9",
      reply: "once",
    }),
  ).resolves.toBeNull();
  expect(state.answerPermission).toHaveBeenCalledOnce();
});

it("leaves an unmarked form to the interaction service", async () => {
  state.interactions = [
    {
      id: "hitl_1",
      sessionId: "s_1",
      runId: "r_1",
      stepId: null,
      toolCallId: "call_ask",
      kind: "clarification",
      request: { title: "Pick" },
      revision: 1,
      status: "pending",
      response: null,
      createdAt: "now",
      resolvedAt: null,
    },
  ];

  await expect(
    answerEngineInteraction({
      sessionId: "s_1",
      interactionId: "hitl_1",
      reply: { revision: 1, action: "submit", answers: { q1: "yes" } },
    }),
  ).resolves.toBeNull();
  expect(state.answerInteraction).not.toHaveBeenCalled();
});

it("wakes the engine's parked call with a stable answer identity", async () => {
  state.permissions = [decision()];
  state.answerPermission.mockImplementation(async () => {
    state.permissions = [
      decision({ action: "allow", userReply: "always", resolvedAt: "now" }),
    ];
    return { sessionId: "s_1", runId: "r_1", loopId: "aloop_1", resumed: true };
  });

  const result = await answerEnginePermission({
    sessionId: "s_1",
    permissionId: "pd_1",
    reply: "always",
  });

  expect(state.answerPermission).toHaveBeenCalledExactlyOnceWith({
    sessionId: "s_1",
    requestId: "permission-answer:pd_1:always",
    permissionId: "pd_1",
    reply: "always",
  });
  expect(result?.decision.userReply).toBe("always");
  expect(state.grant).toHaveBeenCalledWith("s_1", "bash", "pd_1", ["*"]);
});

it("answers a resolved permission from history without waking the engine", async () => {
  state.permissions = [
    decision({ action: "allow", userReply: "once", resolvedAt: "now" }),
  ];

  await expect(
    answerEnginePermission({
      sessionId: "s_1",
      permissionId: "pd_1",
      reply: "once",
    }),
  ).resolves.toEqual({
    decision: expect.objectContaining({ userReply: "once" }),
  });
  expect(state.answerPermission).not.toHaveBeenCalled();

  await expect(
    answerEnginePermission({
      sessionId: "s_1",
      permissionId: "pd_1",
      reply: "reject",
    }),
  ).rejects.toMatchObject({ code: "PERMISSION_CONFLICT", status: 409 });
});

it("maps a call that is no longer parked to an expired permission", async () => {
  state.permissions = [decision()];
  state.answerPermission.mockRejectedValue(
    new RuntimeSidecarError({
      type: "error",
      code: "PERMISSION_NOT_PENDING",
      message: "permission pd_1 is not waiting for an answer",
    }),
  );

  await expect(
    answerEnginePermission({
      sessionId: "s_1",
      permissionId: "pd_1",
      reply: "once",
    }),
  ).rejects.toMatchObject({ code: "PERMISSION_EXPIRED", status: 409 });
});

it("answers an engine form and returns its stored record", async () => {
  state.interactions = [
    {
      id: "hitl_1",
      sessionId: "s_1",
      runId: "r_1",
      stepId: null,
      toolCallId: "call_ask",
      kind: "clarification",
      request: { title: "Pick" },
      revision: 1,
      status: "pending",
      response: null,
      createdAt: "now",
      resolvedAt: null,
      engine: "rust",
    },
  ];
  state.answerInteraction.mockImplementation(async () => {
    state.interactions = [
      {
        ...(state.interactions[0] as Record<string, unknown>),
        status: "answered",
        response: { revision: 1, action: "submit", answers: { q1: "yes" } },
        resolvedAt: "now",
      },
    ];
    return { sessionId: "s_1", runId: "r_1", loopId: "aloop_1", resumed: true };
  });

  const reply = { revision: 1, action: "submit" as const, answers: { q1: "yes" } };
  const result = await answerEngineInteraction({
    sessionId: "s_1",
    interactionId: "hitl_1",
    reply,
  });

  expect(state.answerInteraction).toHaveBeenCalledExactlyOnceWith({
    sessionId: "s_1",
    requestId: "interaction-answer:hitl_1:1:submit",
    interactionId: "hitl_1",
    revision: 1,
    reply,
  });
  expect(result?.status).toBe("answered");
});
