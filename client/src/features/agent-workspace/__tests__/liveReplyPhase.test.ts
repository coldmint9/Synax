import { describe, expect, it } from "vitest";
import type {
  AgentRunStep,
  AgentRuntimeMessage,
} from "../../../adapters/transport/agentRuntime";
import { liveRunHasOutput } from "../state/liveReplyPhase";

const step = (id: string, runId: string) =>
  ({
    id,
    runId,
    sessionId: "session",
    index: 0,
    status: "running",
    startedAt: "",
    completedAt: null,
    finishReason: null,
    model: "test-model",
    metadata: {},
  }) as unknown as AgentRunStep;

const message = (patch: Partial<AgentRuntimeMessage>) =>
  ({
    id: "message",
    sessionId: "session",
    runId: "run",
    stepId: null,
    role: "assistant",
    content: "",
    metadata: {},
    createdAt: "",
    ...patch,
  }) as AgentRuntimeMessage;

const base = {
  steps: [] as AgentRunStep[],
  messages: [] as AgentRuntimeMessage[],
  completedSteps: [] as never[],
  runId: "run" as string | null,
};

describe("liveRunHasOutput", () => {
  it("treats a parked step or a persisted answer as the run's first output", () => {
    expect(liveRunHasOutput(base)).toBe(false);
    expect(liveRunHasOutput({ ...base, messages: [message({ content: "Answer" })] })).toBe(true);
    expect(
      liveRunHasOutput({
        ...base,
        completedSteps: [{ stepId: "step", stepIndex: 0, blocks: [] }] as never,
      }),
    ).toBe(true);
  });

  it("counts a thought as output and ignores the reader's own turn", () => {
    expect(
      liveRunHasOutput({ ...base, messages: [message({ role: "user", content: "Question" })] }),
    ).toBe(false);
    
    expect(
      liveRunHasOutput({ ...base, messages: [message({ metadata: { type: "thinking" } })] }),
    ).toBe(false);
    expect(
      liveRunHasOutput({
        ...base,
        messages: [message({ content: "Thought", metadata: { type: "thinking" } })],
      }),
    ).toBe(true);
  });

  it("attributes a message through its step when the message carries no run", () => {
    const steps = [step("step-1", "run")];
    expect(
      liveRunHasOutput({
        ...base,
        steps,
        messages: [message({ runId: null, stepId: "step-1", content: "Answer" })],
      }),
    ).toBe(true);
    expect(
      liveRunHasOutput({
        ...base,
        steps,
        messages: [message({ runId: "old-run", stepId: "step-old", content: "Old answer" })],
      }),
    ).toBe(false);
  });

  it("cannot attribute output before the run is known", () => {
    expect(
      liveRunHasOutput({ ...base, runId: null, messages: [message({ content: "Answer" })] }),
    ).toBe(false);
  });
});
