import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRun, AgentSession, ToolExecutionInput } from "../contracts.js";
import { AgentValidationError } from "../runtime-errors.js";
import { agentRuntimeStore } from "../session-store.js";
import { runtimeSessionControl } from "../sidecar/runtime-session-control.js";
import { closeoutTool } from "../tools/closeout.js";

vi.mock("../sidecar/runtime-repository.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sidecar/runtime-repository.js")>()),
  patchRuntime: vi.fn(async () => ({ permissions: [], interactions: [] })),
}));

function session(id: string): AgentSession {
  return {
    id,
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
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
    activeRunId: "run-1",
    pendingResumeToken: null,
    sessionMetadata: null,
  };
}

function closeout(overrides: Partial<ToolExecutionInput> = {}): ToolExecutionInput {
  return {
    sessionId: "session-1",
    runId: "run-1",
    stepId: null,
    toolCallId: "call-1",
    toolId: closeoutTool.id,
    category: "task",
    mutability: "task",
    args: {
      recap: "已定位并修复问题，相关测试通过。",
      ask: "要继续处理剩余事项吗？",
      steps: [
        { kind: "continue", label: "继续", title: "继续处理", prompt: "继续处理剩余事项。", primary: true },
        { kind: "new_session", label: "新会话", title: "在新会话中开始", prompt: "在新会话中开始一个独立任务。" },
      ],
    },
    ...overrides,
  };
}

function uiSnapshot(run: AgentRun | null) {
  return { session: session("session-1"), run, cursor: 0, liveChunks: [], completedStepIds: [] };
}

describe("closeout.report precondition", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(runtimeSessionControl, "uiSnapshotAuthoritative")
      .mockResolvedValue(uiSnapshot(null));
    agentRuntimeStore.reset();
    agentRuntimeStore.createSession(session("session-1"));
  });

  it("refuses to turn an actionable acceptance item into a closeout choice", async () => {
    vi.mocked(runtimeSessionControl.uiSnapshotAuthoritative).mockResolvedValue(uiSnapshot({
      id: "run-1", sessionId: "session-1", status: "running", model: null,
      startedAt: "2026-01-01T00:00:00.000Z", completedAt: null,
      triggerMessageId: null, currentStep: 1, stopReason: null,
      metadata: {
        turnAcceptanceRequired: true,
        turnAcceptance: { items: [{ criterion: "Try the changed behavior", status: "pending" }] },
      },
    }));
    await expect(closeoutTool.execute(closeout())).rejects.toThrow("Try the changed behavior");
    expect(agentRuntimeStore.getSession("session-1").sessionMetadata?.closeout).toBeUndefined();
  });

  it("records the report for the run before any step of it is visible", async () => {
    
    
    
    
    const result = await closeoutTool.execute(closeout({ stepId: null }));

    expect(result.result).toMatchObject({ ok: true, steps: 2 });
    expect(agentRuntimeStore.getSession("session-1").sessionMetadata).toMatchObject({
      closeout: { runId: "run-1", recap: "已定位并修复问题，相关测试通过。" },
    });
  });

  it("refuses a closeout that names no run", async () => {
    const call = async () => closeoutTool.execute(closeout({ runId: null }));

    await expect(call).rejects.toBeInstanceOf(AgentValidationError);
    await expect(call).rejects.toThrow("A closeout requires an active run.");
    expect(agentRuntimeStore.getSession("session-1").sessionMetadata?.closeout).toBeUndefined();
  });
});
