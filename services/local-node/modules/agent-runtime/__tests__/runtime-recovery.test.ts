import { beforeEach, describe, expect, it, vi } from "vitest";
import { admitActiveFixtureRun, resetAgentRuntimeFixtures, plannerSessionInput } from "./agent-runtime-fixtures.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore } from "../session-store.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { interactionService } from "../interaction-service.js";
import { makeRuntimeId, nowIso } from "../runtime-ids.js";
import { runtimeFacade } from "../sidecar/runtime-facade.js";
import { runtimeClient } from "../sidecar/runtime-repository.js";
import {
  needsRuntimeRecovery,
  recoverRuntime,
  recoverRuntimeSession,
  settleAbandonedExecution,
} from "../runtime-recovery.js";

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
});


async function parkOnQuestion(sessionId: string) {
  const run = await admitActiveFixtureRun(sessionId, "Ask which file");
  const at = nowIso();
  const step = agentRuntimeStore.appendRunStep({
    id: makeRuntimeId("stp"), runId: run.id, sessionId, index: 1, status: "running",
    model: null, startedAt: at, completedAt: null, finishReason: null, metadata: {},
  });
  const call = agentRuntimeStore.appendToolCall({
    id: makeRuntimeId("call"), sessionId, runId: run.id, stepId: step.id,
    modelToolCallId: "provider-question", toolId: "human.ask", category: "task",
    mutability: "read", argsHash: "", inputSummary: "Which file?", inputRef: {},
    outputSummary: null, outputRef: null, status: "running", permissionDecisionId: null,
    startedAt: at, endedAt: null, error: null,
  });
  const form = await interactionService.requestAuthoritative({
    sessionId, runId: run.id, stepId: step.id, toolCallId: call.id, kind: "clarification",
    request: { title: "Pick a file", questions: [{ id: "file", type: "text", label: "Which file?" }] },
  });
  return { run, step, call, form };
}

describe("recoverRuntime", () => {
  it("cleans up an uncommitted fork from a previous host without exposing an empty session", async () => {
    const session = agentSessionRuntime.create({ ...plannerSessionInput, sessionMetadata: {
      forkPreparing: true, forkRequestId: "interrupted-copy", forkHostId: "old-host",
    } }, { forkPreparing: true });
    await agentRuntimeStore.flushSession(session.id);
    expect(needsRuntimeRecovery({ ...session, runtimeRecoveryRequired: false })).toBe(true);
    await expect(recoverRuntimeSession("new-host", session.id)).resolves.toMatchObject({ reviewed: 1 });
    const recovered = await runtimeFacade.sessionSummaryAuthoritative(session.id);
    expect(recovered.sessionMetadata).toMatchObject({ forkPreparing: false, forkCopyComplete: false, forkInterrupted: true });
    expect(recovered.sessionMetadata?.deletedAt).toBeTruthy();
    expect(agentRuntimeStore.listSessions({ limit: Infinity })).not.toContainEqual(expect.objectContaining({ id: session.id }));
  });
  it("leaves settled indexed sessions cold but still checks live leases and older indexes", () => {
    const summary = { status: "completed", activeRunId: null, runtimeRecoveryRequired: false } as Parameters<typeof needsRuntimeRecovery>[0];
    expect(needsRuntimeRecovery(summary)).toBe(false);
    expect(needsRuntimeRecovery({ ...summary, runtimeRecoveryRequired: true })).toBe(true);
    expect(needsRuntimeRecovery({ ...summary, runtimeRecoveryRequired: undefined })).toBe(true);
    expect(needsRuntimeRecovery({ ...summary, status: "running" })).toBe(true);
    expect(needsRuntimeRecovery({ ...summary, activeRunId: "run" })).toBe(true);
  });
  it('recovers an idle target without enumerating sessions or reading every transcript collection', async () => {
    const session = agentSessionRuntime.create(plannerSessionInput);
    await agentRuntimeStore.flushSession(session.id);
    await runtimeFacade.sessionPatch(session.id, 'idle-before-boot', { status: 'completed', activeRunId: null });
    const list = vi.spyOn(runtimeFacade, 'listSessionProjection').mockRejectedValue(new Error('global index not ready'));
    const hydrate = vi.spyOn(agentRuntimeStore, 'hydrateSession').mockRejectedValue(new Error('history should remain cold'));
    try {
      await expect(recoverRuntimeSession('new-host', session.id)).resolves.toMatchObject({ reviewed: 0 });
      expect(list).not.toHaveBeenCalled();
      expect(hydrate).not.toHaveBeenCalled();
    } finally { list.mockRestore(); hydrate.mockRestore(); }
  });
  it("settles a stranded runtime control marker instead of parking a manual retry", async () => {
    const sessionId = agentSessionRuntime.create(plannerSessionInput).id;
    const run = await admitActiveFixtureRun(sessionId, "Ask which file");
    await runtimeFacade.finishExecution(sessionId, { ...run, status: "completed", completedAt: new Date().toISOString() });
    const snapshot = await runtimeClient().snapshot(sessionId);
    
    await runtimeClient().controlCommand({
      sessionId,
      requestId: `stop_unconfirmed:${sessionId}:${run.id}`,
      epoch: snapshot.epoch,
      revision: snapshot.revision,
      operation: "stop_unconfirmed",
      payload: { runId: "", reason: "The runtime restarted without a confirmed active run." },
    });
    await agentRuntimeStore.hydrateSession(sessionId, true);

    await expect(recoverRuntime("host-first-start")).resolves.toBeDefined();
    
    await expect(recoverRuntime("host-later-start")).resolves.toBeDefined();
    await expect(recoverRuntime("host-later-start")).resolves.toBeDefined();
    
    const control = await runtimeFacade.controlState(sessionId) as { runtimeControl?: { state?: string } };
    expect(control.runtimeControl ?? null).toBeNull();
    const settled = await runtimeFacade.uiSnapshotAuthoritative(sessionId);
    expect(settled.session.status).toBe("interrupted");
    expect((settled.session.sessionMetadata as { runtimeControl?: unknown } | undefined)?.runtimeControl ?? null).toBeNull();
  });

  it("settles a legacy recovery receipt whose absent run was encoded as null", async () => {
    const sessionId = agentSessionRuntime.create(plannerSessionInput).id;
    const reason = "The runtime restarted without a confirmed active run. Continue the session explicitly.";
    const snapshot = await runtimeClient().snapshot(sessionId);

    
    await runtimeClient().controlCommand({
      sessionId,
      requestId: `recovery-unconfirmed:${sessionId}`,
      epoch: snapshot.epoch,
      revision: snapshot.revision,
      operation: "stop_unconfirmed",
      payload: { runId: null, reason },
    });
    
    await runtimeFacade.sessionPatch(sessionId, "clear-legacy-recovery", {
      status: "running",
      activeRunId: null,
      sessionMetadata: { runtimeControl: null },
    });
    await agentRuntimeStore.hydrateSession(sessionId, true);

    await expect(recoverRuntime("legacy-receipt-host")).resolves.toBeDefined();
    const control = await runtimeFacade.controlState(sessionId) as { runtimeControl?: { state?: string } };
    expect(control.runtimeControl ?? null).toBeNull();
  });

  it("clears a stop fence whose run id no longer matches anything", async () => {
    const sessionId = agentSessionRuntime.create(plannerSessionInput).id;
    const run = await admitActiveFixtureRun(sessionId, "Ask which file");
    await runtimeFacade.finishExecution(sessionId, {
      ...run,
      status: "completed",
      completedAt: new Date().toISOString(),
    });
    const snapshot = await runtimeClient().snapshot(sessionId);
    
    await runtimeClient().controlCommand({
      sessionId,
      requestId: `stop_unconfirmed:${sessionId}:${run.id}`,
      epoch: snapshot.epoch,
      revision: snapshot.revision,
      operation: "stop_unconfirmed",
      payload: { runId: run.id, reason: "Shutdown was not confirmed." },
    });
    await agentRuntimeStore.hydrateSession(sessionId, true);

    await recoverRuntimeSession("other-host", sessionId);

    const control = await runtimeFacade.controlState(sessionId) as { runtimeControl?: unknown };
    expect(control.runtimeControl ?? null).toBeNull();
    const settled = await runtimeFacade.uiSnapshotAuthoritative(sessionId);
    expect(settled.session.status).toBe("interrupted");
    expect((settled.session.sessionMetadata as { runtimeControl?: unknown } | undefined)?.runtimeControl ?? null).toBeNull();
  });

  it("keeps an interrupted question answerable instead of pausing the session", async () => {
    ensureSynaxAgentRegistered();
    const session = agentSessionRuntime.create({ ...plannerSessionInput, profileId: "synax", workDir: process.cwd() });
    const { form, call } = await parkOnQuestion(session.id);

    await recoverRuntimeSession("new-host", session.id);

    const recovered = await runtimeFacade.uiSnapshotAuthoritative(session.id);
    expect(recovered.session).toMatchObject({
      status: "waiting_input",
      activeRunId: null,
      pendingResumeToken: `interaction:${form.id}`,
      blockedReason: "Pick a file",
    });
    expect(recovered.run!.status).toBe("interrupted");
    
    expect(interactionService.pending(session.id)).toMatchObject({ id: form.id, status: "pending" });
    const control = await runtimeFacade.controlState(session.id) as { interactions?: Array<Record<string, unknown>> };
    expect(control.interactions).toContainEqual(expect.objectContaining({ id: form.id, status: "pending" }));
    expect(agentRuntimeStore.getToolCall(session.id, call.id).status).toBe("pending");
    expect(agentRuntimeStore.getSession(session.id)).toMatchObject({
      status: "waiting_input",
      activeRunId: null,
      pendingResumeToken: `interaction:${form.id}`,
    });
  });

  it("marks the session interrupted when the abandoned run had no open question", async () => {
    const session = agentSessionRuntime.create({ ...plannerSessionInput, workDir: process.cwd() });
    const run = await admitActiveFixtureRun(session.id, "Write the file");

    await recoverRuntimeSession("new-host", session.id);

    const recovered = await runtimeFacade.uiSnapshotAuthoritative(session.id);
    expect(recovered.session).toMatchObject({ status: "interrupted", activeRunId: null, pendingResumeToken: null });
    expect(recovered.run!.status).toBe("interrupted");
    expect(run.id).toBe(recovered.run!.id);
  });
});

describe("settleAbandonedExecution", () => {
  it("closes the dead executor's lease so the next admission is not busy", async () => {
    const sessionId = agentSessionRuntime.create(plannerSessionInput).id;
    const run = await admitActiveFixtureRun(sessionId, "Long task");
    const opened = await runtimeClient().snapshot(sessionId);
    await runtimeClient().controlCommand({
      sessionId,
      requestId: `execution-open:${run.id}`,
      epoch: opened.epoch,
      revision: opened.revision,
      operation: "execution_open",
      payload: {
        sessionId,
        runId: run.id,
        epoch: "dead-worker-epoch",
        hostId: "dead-worker",
      },
    });
    const reason = "Agent session worker exited (code 0, signal null).";
    
    await runtimeFacade.sessionPatch(sessionId, "worker-exit", {
      status: "interrupted",
      activeRunId: null,
      blockedReason: reason,
    });
    await agentRuntimeStore.hydrateSession(sessionId, true);

    const { acceptRuntimeRunAuthoritative } = await import("../run-admission.js");
    await expect(
      acceptRuntimeRunAuthoritative(sessionId, { message: "next" }, "next-turn"),
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });

    await expect(settleAbandonedExecution(sessionId, reason)).resolves.toBe(true);

    const settled = await runtimeClient().snapshot(sessionId);
    expect(settled.activeRunId ?? null).toBeNull();
    const control = await runtimeFacade.controlState(sessionId) as {
      executionLease?: { closed?: boolean };
    };
    expect(control.executionLease?.closed).toBe(true);
    const restored = await runtimeFacade.uiSnapshotAuthoritative(sessionId);
    expect(restored.run).toMatchObject({ id: run.id, status: "interrupted", stopReason: reason });

    
    await expect(settleAbandonedExecution(sessionId, reason)).resolves.toBe(false);
    const accepted = await acceptRuntimeRunAuthoritative(
      sessionId,
      { message: "next" },
      "next-turn",
    );
    
    expect(accepted.run.status).toBe("running");
  });
});

describe("recoverRuntime interrupted compactions", () => {
  async function seedCompaction(sessionId: string, hostId: string) {
    await runtimeFacade.controlCommand({
      sessionId,
      requestId: `seed-compaction:${hostId}`,
      operation: "compaction_lock",
      payload: { ownerId: `cmp-${hostId}`, hostId },
    });
  }

  it("clears the compaction bar a previous host left behind", async () => {
    const session = agentSessionRuntime.create(plannerSessionInput);
    await agentRuntimeStore.flushSession(session.id);
    await seedCompaction(session.id, "old-host");
    const before = await runtimeFacade.sessionSummaryAuthoritative(session.id);
    expect(before.sessionMetadata).toMatchObject({
      runtimeControl: { state: "compacting", hostId: "old-host" },
      contextCompaction: { status: "running" },
    });

    await expect(recoverRuntimeSession("new-host", session.id)).resolves.toMatchObject({ reviewed: 1 });

    
    const after = await runtimeFacade.sessionSummaryAuthoritative(session.id);
    expect(after.sessionMetadata?.runtimeControl ?? null).toBeNull();
    expect(after.sessionMetadata?.contextCompaction ?? null).toBeNull();
  });

  it("never revokes a compaction that is still running in this host", async () => {
    const session = agentSessionRuntime.create(plannerSessionInput);
    await agentRuntimeStore.flushSession(session.id);
    await seedCompaction(session.id, "live-host");

    await expect(recoverRuntimeSession("live-host", session.id)).resolves.toMatchObject({ reviewed: 0 });

    const after = await runtimeFacade.sessionSummaryAuthoritative(session.id);
    expect(after.sessionMetadata?.contextCompaction).toMatchObject({ status: "running" });
  });
});

