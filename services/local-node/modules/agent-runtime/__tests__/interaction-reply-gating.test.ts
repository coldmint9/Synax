import { beforeEach, describe, expect, it } from "vitest";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { interactionService } from "../interaction-service.js";
import { makeRuntimeId, nowIso } from "../runtime-ids.js";




describe("interaction reply gating", () => {
  let sessionId: string;
  let runId: string;
  let stepId: string;

  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
    ensureSynaxAgentRegistered();
    const session = agentSessionRuntime.create({
      projectId: "project-alpha",
      profileId: "synax",
      prompt: "Ask, then write.",
      workDir: process.cwd(),
    });
    sessionId = session.id;
    runId = makeRuntimeId("run");
    stepId = makeRuntimeId("stp");
    store.appendRun({
      id: runId,
      sessionId,
      status: "running",
      startedAt: nowIso(),
      completedAt: null,
      triggerMessageId: null,
      currentStep: 1,
      stopReason: null,
      model: null,
      metadata: {},
    });
    store.appendRunStep({
      id: stepId,
      sessionId,
      runId,
      index: 1,
      status: "running",
      model: null,
      startedAt: nowIso(),
      completedAt: null,
      finishReason: null,
      metadata: {},
    });
    store.updateSession(sessionId, { status: "running", activeRunId: runId });
  });

  function registerAskCall(toolCallId: string): void {
    store.appendToolCall({
      id: toolCallId,
      sessionId,
      runId,
      stepId,
      modelToolCallId: "provider-ask",
      toolId: "human.ask",
      category: "task",
      mutability: "read",
      argsHash: store.hashArgs({}),
      inputSummary: "human.ask",
      inputRef: {},
      outputSummary: null,
      outputRef: null,
      status: "running",
      permissionDecisionId: null,
      startedAt: nowIso(),
      endedAt: null,
      error: null,
    });
  }

  function requestAsk(toolCallId: string) {
    return interactionService.request({
      sessionId,
      runId,
      stepId,
      toolCallId,
      kind: "clarification",
      request: {
        title: "Pick a file",
        questions: [{ id: "file", type: "text", label: "Which file?" }],
      },
    });
  }

  function ask(): { interactionId: string; toolCallId: string } {
    const toolCallId = makeRuntimeId("tc");
    registerAskCall(toolCallId);
    return { interactionId: requestAsk(toolCallId).id, toolCallId };
  }

  
  function askTwo(): string {
    const toolCallId = makeRuntimeId("tc");
    registerAskCall(toolCallId);
    return interactionService.request({
      sessionId,
      runId,
      stepId,
      toolCallId,
      kind: "clarification",
      request: {
        title: "Pick files",
        questions: [
          { id: "file", type: "text", label: "Which file?" },
          { id: "note", type: "text", label: "Anything else?" },
        ],
      },
    }).id;
  }

  
  function revealPermission(): void {
    store.updateSession(sessionId, {
      status: "waiting_permission",
      activeRunId: runId,
      pendingResumeToken: "permission-token",
      blockedReason: "Write access required.",
    });
  }

  function replyPermission(): void {
    store.updateSession(sessionId, {
      status: "running",
      activeRunId: runId,
      pendingResumeToken: null,
      blockedReason: null,
    });
  }

  it.each([
    ["a permission prompt is pending", revealPermission],
    ["the permission prompt was just answered", replyPermission],
  ])("accepts a form reply while %s", (_label, move) => {
    const { interactionId } = ask();
    move();
    const replied = interactionService.reply(sessionId, interactionId, {
      revision: 1,
      action: "submit",
      answers: { file: "README.md" },
    });
    expect(replied.status).toBe("answered");
    expect(replied.response).toMatchObject({ action: "submit" });
  });

  it("keeps the answered form ready for the resuming executor", () => {
    const { interactionId } = ask();
    revealPermission();
    interactionService.reply(sessionId, interactionId, {
      revision: 1,
      action: "submit",
      answers: { file: "README.md" },
    });
    expect(interactionService.ready(sessionId)).toMatchObject({
      id: interactionId,
      status: "answered",
    });
    replyPermission();
    expect(interactionService.ready(sessionId)).toMatchObject({
      id: interactionId,
    });
  });

  it.each(["completed", "interrupted", "failed", "interrupted", "cancelled"] as const)("accepts an unanswered form after the session became %s", (status) => {
    const { interactionId } = ask();
    const runStatus = status === "interrupted" ? "interrupted" : status;
    store.updateRun(runId, { status: runStatus, completedAt: nowIso() });
    store.updateSession(sessionId, {
      status,
      activeRunId: null,
      completedAt: nowIso(),
    });
    const reply = { revision: 1, action: "submit", answers: { file: "README.md" } };
    const interaction = interactionService.reply(sessionId, interactionId, reply);
    expect(interaction).toMatchObject({ status: "answered", response: reply,
      restartRequestId: `interaction-restart:${interactionId}` });
    expect(interactionService.reply(sessionId, interactionId, reply)).toEqual(interaction);
    expect(store.getSession(sessionId)).toMatchObject({ status, activeRunId: null });
    expect(store.getRun(runId).status).toBe(runStatus);
    expect(interactionService.ready(sessionId)).toBeNull();
  });

  it("does not submit an old form into a different active run", () => {
    const { interactionId } = ask();
    store.updateRun(runId, { status: "interrupted", completedAt: nowIso() });
    store.updateSession(sessionId, { status: "running", activeRunId: "new-run" });
    expect(() => interactionService.reply(sessionId, interactionId, {
      revision: 1, action: "submit", answers: { file: "README.md" },
    })).toThrow(/no longer accepts input/);
    expect(interactionService.pending(sessionId)?.id).toBe(interactionId);
  });

  it("still validates an inactive form before resolving it", () => {
    const { interactionId } = ask();
    store.updateRun(runId, { status: "interrupted", completedAt: nowIso() });
    store.updateSession(sessionId, { status: "interrupted", activeRunId: null });
    expect(() => interactionService.reply(sessionId, interactionId, {
      revision: 2, action: "submit", answers: { file: "README.md" },
    })).toThrow(/stale/);
    expect(() => interactionService.reply(sessionId, interactionId, {
      revision: 1, action: "submit", answers: {},
    })).toThrow(/Answer required/);
    expect(interactionService.pending(sessionId)?.id).toBe(interactionId);
  });

  

  it("accepts a hand-filled answer to a select question", () => {
    const toolCallId = makeRuntimeId("tc");
    registerAskCall(toolCallId);
    const interactionId = interactionService.request({
      sessionId,
      runId,
      stepId,
      toolCallId,
      kind: "clarification",
      request: {
        title: "Pick a mode",
        questions: [
          {
            id: "mode",
            type: "single_select",
            label: "Which mode?",
            options: [{ value: "fast", label: "Fast" }],
          },
        ],
      },
    }).id;
    const reply = {
      revision: 1,
      action: "submit" as const,
      answers: { mode: "先按清单排一版" },
    };
    const replied = interactionService.reply(sessionId, interactionId, reply);
    expect(replied.status).toBe("answered");
    expect(replied.response).toMatchObject({ answers: { mode: "先按清单排一版" } });
  });

  


  describe("per-question skip", () => {
    it("accepts a submit whose remaining questions are skipped", () => {
      const interactionId = askTwo();
      const reply = {
        revision: 1,
        action: "submit",
        answers: { file: "README.md" },
        skipped: ["note"],
      };
      const replied = interactionService.reply(sessionId, interactionId, reply);
      expect(replied.status).toBe("answered");
      expect(replied.response).toMatchObject({
        action: "submit",
        answers: { file: "README.md" },
        skipped: ["note"],
      });
      expect(replied.response?.message).toContain('Anything else?');
      expect(replied.response?.message).toMatch(/not treat a skipped question as a refusal/);
      
      expect(interactionService.reply(sessionId, interactionId, reply)).toEqual(
        replied,
      );
    });

    it.each([
      [
        "an answered question",
        { answers: { file: "README.md", note: "Also this" }, skipped: ["note"] },
        /Skipped question was answered/,
      ],
      [
        "a cancel",
        { action: "cancel", skipped: ["note"] },
        /Only a submitted form can skip/,
      ],
      [
        "a question the form never asked",
        { answers: { file: "README.md" }, skipped: ["missing"] },
        /Unknown skipped question/,
      ],
    ])("rejects skipping through %s", (_label, extra, pattern) => {
      const interactionId = askTwo();
      expect(() =>
        interactionService.reply(sessionId, interactionId, {
          revision: 1,
          action: "submit",
          answers: { file: "README.md" },
          ...extra,
        }),
      ).toThrow(pattern);
      expect(interactionService.pending(sessionId)?.id).toBe(interactionId);
    });
  });

  


  describe("one form per checkpoint", () => {
    it("reuses the form the checkpoint already opened", () => {
      const toolCallId = makeRuntimeId("tc");
      registerAskCall(toolCallId);
      const first = requestAsk(toolCallId);
      const replayed = requestAsk(toolCallId);
      expect(replayed.id).toBe(first.id);
      expect(interactionService.list(sessionId)).toHaveLength(1);
      expect(interactionService.pending(sessionId)?.id).toBe(first.id);
    });

    it("does not reopen a checkpoint the user already answered", () => {
      const toolCallId = makeRuntimeId("tc");
      registerAskCall(toolCallId);
      const first = requestAsk(toolCallId);
      interactionService.reply(sessionId, first.id, {
        revision: 1,
        action: "submit",
        answers: { file: "README.md" },
      });
      expect(() => requestAsk(toolCallId)).toThrow(/already asked the user/);
      expect(interactionService.list(sessionId)).toHaveLength(1);
    });
  });
});
