








import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  answerPermission: vi.fn(),
  answerInteraction: vi.fn(),
  replyInteraction: vi.fn(async () => {}),
  resume: vi.fn(),
  submitAsync: vi.fn(async () => ({ run: { id: "run_1" }, reused: false })),
  facade: {
    listHistoryObjects: vi.fn(),
    sessionSummaryAuthoritative: vi.fn(),
    controlCommand: vi.fn(),
  },
}));

vi.mock("../../agent-runtime/session-engine-answers.js", () => ({
  answerEnginePermission: state.answerPermission,
  answerEngineInteraction: state.answerInteraction,
}));
vi.mock("../../agent-runtime/interaction-reply.js", () => ({
  replyAndContinueInteraction: state.replyInteraction,
}));
vi.mock("../../agent-runtime/sidecar/runtime-facade.js", () => ({
  runtimeFacade: state.facade,
}));
vi.mock("../../agent-runtime/run-coordinator.js", () => ({
  runCoordinator: { resume: state.resume, submitAsync: state.submitAsync },
}));
vi.mock("../../agent-runtime/session-engine-route.js", () => ({
  assertSessionEngineTurn: async () => {},
}));
vi.mock("../../agent-runtime/session-store.js", () => ({ agentRuntimeStore: {} }));
vi.mock("../../agent-runtime/root-session-service.js", () => ({
  createRootSession: vi.fn(),
  warmRootSession: vi.fn(),
}));
vi.mock("../../agent-runtime/session-projection.js", () => ({
  normalizeAgentSessionStatus: (status: string) => status,
}));
vi.mock("../../agent-runtime/runtime-bus.js", () => ({
  runtimeBus: { subscribe: () => () => {} },
}));
vi.mock("../../agent-runtime/session-environment.js", () => ({
  invalidateSessionEnvironment: vi.fn(),
}));
vi.mock("../../agent-runtime/permission-timeout-sweeper.js", () => ({
  retireExpiredPermission: vi.fn(),
}));

import { createAgentRuntimeFlowPort } from "../delivery-adapter.js";

afterEach(() => {
  for (const spy of [
    state.answerPermission,
    state.answerInteraction,
    state.replyInteraction,
    state.resume,
    state.submitAsync,
    state.facade.listHistoryObjects,
    state.facade.sessionSummaryAuthoritative,
    state.facade.controlCommand,
  ])
    spy.mockClear();
});

it("answers an approval the engine holds through the engine, not permission_reply", async () => {
  state.answerPermission.mockResolvedValue({ decision: { id: "perm_1" }, session: {} });

  await createAgentRuntimeFlowPort().replyPermission("s_flow", "perm_1", "once");

  expect(state.answerPermission).toHaveBeenCalledWith({
    sessionId: "s_flow",
    permissionId: "perm_1",
    reply: "once",
  });
  expect(state.facade.controlCommand).not.toHaveBeenCalled();
});

it("keeps the Node reply path for an approval the fork owns", async () => {
  state.answerPermission.mockResolvedValue(null);
  state.facade.listHistoryObjects.mockResolvedValue([
    { id: "perm_1", runId: "run_1", resolvedAt: null },
  ]);
  state.facade.sessionSummaryAuthoritative.mockResolvedValue({ id: "s_flow", activeRunId: "run_1" });
  state.facade.controlCommand.mockResolvedValue({ entity: { resumeToken: null } });

  await createAgentRuntimeFlowPort().replyPermission("s_flow", "perm_1", "reject");

  expect(state.facade.controlCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      operation: "permission_reply",
      payload: { id: "perm_1", reply: "reject" },
    }),
  );
});

it("answers an engine form through the engine and never the Node interaction service", async () => {
  const reply = { revision: 1, action: "submit" as const, answers: { q1: "yes" } };
  state.answerInteraction.mockResolvedValue({ id: "int_1" });

  await createAgentRuntimeFlowPort().replyInteraction("s_flow", "int_1", reply);

  expect(state.answerInteraction).toHaveBeenCalledWith({
    sessionId: "s_flow",
    interactionId: "int_1",
    reply,
  });
  expect(state.replyInteraction).not.toHaveBeenCalled();
});

it("keeps the Node interaction path for a form the fork owns", async () => {
  const reply = { revision: 2, action: "skip" as const };
  state.answerInteraction.mockResolvedValue(null);

  await createAgentRuntimeFlowPort().replyInteraction("s_flow", "int_2", reply);

  expect(state.replyInteraction).toHaveBeenCalledWith("s_flow", "int_2", reply);
});
