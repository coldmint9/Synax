







import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  snapshot: vi.fn(),
  recent: vi.fn(),
  history: vi.fn(),
  badges: vi.fn(),
  tail: vi.fn(),
}));

vi.mock("../../agent-runtime/sidecar/runtime-facade.js", () => ({
  runtimeFacade: {
    sessionSummaryAuthoritative: state.snapshot,
    listRecentMessages: state.recent,
    listHistoryObjects: state.history,
    listSessionBadges: state.badges,
    sessionTail: state.tail,
  },
}));

import { runCoordinator } from "../../agent-runtime/run-coordinator.js";
import {
  forgetSessionEngineRun,
  stopSessionEngineWatch,
  trackSessionEngineRun,
} from "../../agent-runtime/session-engine-lifecycle.js";
import { createAgentRuntimeFlowPort } from "../delivery-adapter.js";

const SESSION = "s_flow_engine";

afterEach(() => {
  forgetSessionEngineRun(SESSION);
  stopSessionEngineWatch();
  state.snapshot.mockReset();
  state.recent.mockReset();
  state.history.mockReset();
  state.badges.mockReset();
  state.tail.mockReset();
});

it("reports a running engine turn and goes idle once the engine settles", async () => {
  
  
  state.snapshot.mockResolvedValue({
    id: SESSION,
    status: "running",
    activeRunId: null,
    blockedReason: null,
    resultSummary: null,
  });
  trackSessionEngineRun(SESSION, "run_engine");

  const port = createAgentRuntimeFlowPort();
  await expect(port.getSession(SESSION)).resolves.toMatchObject({ status: "running" });

  
  const settled = runCoordinator.waitForSessionIdle(SESSION);
  let resolved = false;
  void settled.then(() => {
    resolved = true;
  });
  await Promise.resolve();
  expect(resolved).toBe(false);

  
  forgetSessionEngineRun(SESSION, "run_engine");
  await settled;

  await expect(port.getSession(SESSION)).resolves.toMatchObject({ status: "idle" });
});

it("counts a just-submitted engine turn as occupying its run slot", async () => {
  
  
  
  state.badges.mockResolvedValue([
    {
      id: SESSION,
      parentSessionId: null,
      status: "completed",
      sessionMetadata: { flow: { channelId: "c_1" } },
    },
  ]);
  trackSessionEngineRun(SESSION, "run_engine");

  await expect(createAgentRuntimeFlowPort().listFlowRunSlots()).resolves.toEqual([
    { channelId: "c_1", state: "running" },
  ]);

  forgetSessionEngineRun(SESSION, "run_engine");
  await expect(createAgentRuntimeFlowPort().listFlowRunSlots()).resolves.toEqual([
    { channelId: "c_1", state: "completed" },
  ]);
});

it("reads an engine turn's reply and tool calls from the shared history", async () => {
  
  
  
  state.recent.mockResolvedValue([
    { id: "m2", runId: "run_engine", role: "assistant", content: "先改了登录页", createdAt: "2026-01-01T00:00:02Z", metadata: {} },
    { id: "m1", runId: "run_older", role: "assistant", content: "旧的回复", createdAt: "2026-01-01T00:00:01Z", metadata: {} },
  ]);
  state.history.mockResolvedValue([
    {
      id: "call_1",
      toolId: "shell",
      category: "shell",
      mutability: "write",
      status: "completed",
      startedAt: "2026-01-01T00:00:01Z",
      inputSummary: "npm test",
      inputRef: null,
    },
  ]);

  const port = createAgentRuntimeFlowPort();

  await expect(port.readReply(SESSION, "run_engine")).resolves.toBe("先改了登录页");
  await expect(port.readReply(SESSION, "run_without_transcript")).resolves.toBeNull();
  await expect(port.readToolCalls(SESSION)).resolves.toMatchObject([{ id: "call_1", toolId: "shell" }]);
});

it("reads user-facing stages from model and tool events in the engine tail", async () => {
  state.tail.mockResolvedValue({
    runId: "run_engine",
    state: "finished",
    events: [
      { seq: 1, kind: "step_started" },
      { seq: 2, kind: "thought_delta", payload: { delta: "private model text" } },
      { seq: 3, kind: "tool_call", payload: { toolCall: { toolId: "file.read", category: "read", status: "pending", inputSummary: "private path" } } },
      { seq: 4, kind: "tool_call", payload: { toolCall: { toolId: "file.read", category: "read", status: "completed" } } },
      { seq: 5, kind: "tool_call", payload: { toolCall: { toolId: "thread.start", category: "task", status: "pending" } } },
    ],
    text: { from: 6, to: 6, delta: "unpublished answer" },
  });
  const onStage = vi.fn();
  await createAgentRuntimeFlowPort().observeWorkStages!(SESSION, "run_engine", new AbortController().signal, onStage);
  expect(onStage.mock.calls).toEqual([["analyzing"], ["reading"], ["delegating"], ["replying"]]);
});
