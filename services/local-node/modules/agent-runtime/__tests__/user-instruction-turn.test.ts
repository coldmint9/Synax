import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRun, AgentRuntimeMessage } from "../contracts.js";
import { getUserInstructionText } from "../plan-execution.js";
import { agentRuntimeStore } from "../session-store.js";

function run(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: "run-1",
    sessionId: "session-1",
    status: "running",
    startedAt: "2026-11-22T12:00:00.000Z",
    completedAt: null,
    triggerMessageId: null,
    currentStep: 0,
    stopReason: null,
    model: null,
    metadata: {},
    ...overrides,
  };
}

function userMessage(
  overrides: Partial<AgentRuntimeMessage> = {},
): AgentRuntimeMessage {
  return {
    id: "msg-1",
    sessionId: "session-1",
    runId: "run-1",
    stepId: null,
    role: "user",
    content: "直接在当前会话实现",
    createdAt: "2026-11-22T12:00:00.000Z",
    metadata: {},
    ...overrides,
  } as AgentRuntimeMessage;
}

afterEach(() => vi.restoreAllMocks());

describe("getUserInstructionText", () => {
  it("reads the input an engine run answers from the run itself", () => {
    
    
    vi.spyOn(agentRuntimeStore, "getRun").mockReturnValue(
      run({
        metadata: {
          runtime: {
            inputOrigin: "user",
            input: { message: "直接在当前会话实现" },
          },
        },
      }),
    );
    vi.spyOn(agentRuntimeStore, "listMessages").mockReturnValue([]);

    expect(getUserInstructionText("session-1", "run-1")).toBe(
      "直接在当前会话实现",
    );
  });

  it("keeps a runtime-started run out of the user's authority", () => {
    vi.spyOn(agentRuntimeStore, "getRun").mockReturnValue(
      run({
        metadata: {
          runtime: {
            inputOrigin: "agent",
            input: { message: "Goal continuation reminder." },
          },
        },
      }),
    );
    vi.spyOn(agentRuntimeStore, "listMessages").mockReturnValue([
      userMessage({ metadata: { source: "system_injection" } }),
    ]);

    expect(getUserInstructionText("session-1", "run-1")).toBeNull();
  });

  it("still resolves a queued input by its run", () => {
    vi.spyOn(agentRuntimeStore, "getRun").mockReturnValue(run());
    vi.spyOn(agentRuntimeStore, "listMessages").mockReturnValue([
      userMessage({ metadata: { source: "input_queue" } }),
    ]);

    expect(getUserInstructionText("session-1", "run-1")).toBe(
      "直接在当前会话实现",
    );
  });
});
