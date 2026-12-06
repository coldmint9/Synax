import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeRoutes } from "../../../transport/http/agent-runtime/index.js";
import { agentRuntimeStore } from "../session-store.js";
import { runCoordinator } from "../run-coordinator.js";
import { toolRegistry } from "../tool-registry.js";
import { permissionPolicy } from "../permission-policy.js";
import { runtimeFacade } from "../sidecar/runtime-facade.js";
import { setSessionWorkspaceRoot, clearSessionWorkspaceRoot } from "../tools/workspace.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { admitActiveFixtureRun, resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";




let dir: string;
const sessions: string[] = [];

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-tier-switch-"));
  fs.mkdirSync(path.join(dir, "workspace"));
  fs.writeFileSync(path.join(dir, "outside.txt"), "alpha");
});

afterEach(async () => {
  for (const id of sessions.splice(0)) clearSessionWorkspaceRoot(id);
  await runCoordinator.waitForIdle();
  fs.rmSync(dir, { recursive: true, force: true });
});


async function parkedApproval(projectId: string, options: { resumeToken?: boolean } = {}) {
  const session = agentSessionRuntime.create({
    projectId,
    profileId: "synax",
    prompt: "Read outside the workspace",
    permissionTier: "boundary",
  });
  sessions.push(session.id);
  setSessionWorkspaceRoot(session.id, path.join(dir, "workspace"));
  const outside = path.join(dir, "outside.txt");
  if (options.resumeToken === false) {
    
    const approval = permissionPolicy.evaluate({
      sessionId: session.id,
      category: "read",
      internalGate: "external_path",
      pattern: outside,
      rules: agentRuntimeStore.getSession(session.id).permissionRules,
      metadata: { toolId: "file.read", args: { path: outside }, mutability: "read" },
    });
    return { sessionId: session.id, permissionId: approval.id, runId: null };
  }
  const run = await admitActiveFixtureRun(session.id, "Read outside the workspace");
  const step = agentRuntimeStore.appendRunStep({
    id: `step-${run.id}`,
    sessionId: session.id,
    runId: run.id,
    index: 1,
    status: "running",
    model: null,
    startedAt: new Date().toISOString(),
    completedAt: null,
    finishReason: null,
    metadata: {},
  });
  const outcome = await toolRegistry.execute(
    session.id,
    "file.read",
    { path: outside },
    { runId: run.id, stepId: step.id, resumeToken: `${run.id}:${step.id}:tc-1` },
  );
  expect(outcome.permission?.action).toBe("ask");
  
  agentRuntimeStore.updateSession(session.id, {
    status: "waiting_permission",
    activeRunId: run.id,
    pendingResumeToken: outcome.permission!.resumeToken,
    blockedReason: outcome.permission!.reason,
  });
  await agentRuntimeStore.flushSession(session.id);
  return { sessionId: session.id, permissionId: outcome.permission!.id, runId: run.id };
}

async function permissionList(sessionId: string) {
  const response = await agentRuntimeRoutes.request(`/sessions/${sessionId}/permissions`);
  expect(response.status).toBe(200);
  return (await response.json()) as {
    items: Array<{ id: string; action: string; userReply: string | null; resolvedAt: string | null; reason: string }>;
  };
}

async function patchTier(sessionId: string, body: Record<string, unknown>) {
  return agentRuntimeRoutes.request(`/sessions/${sessionId}/permissions`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

it("answers the approval a parked Run was waiting on when the session switches to unrestricted", async () => {
  const { sessionId, permissionId } = await parkedApproval("tier-switch-project");

  const switched = await patchTier(sessionId, { permissionTier: "unrestricted" });
  expect(switched.status).toBe(200);
  const payload = (await switched.json()) as {
    session: { status: string; pendingResumeToken: string | null; blockedReason: string | null };
  };
  
  expect(payload.session).toMatchObject({
    status: "running",
    pendingResumeToken: null,
    blockedReason: null,
  });

  const listed = await permissionList(sessionId);
  expect(listed.items.find((item) => item.id === permissionId)).toMatchObject({
    action: "allow",
    userReply: "once",
    reason: expect.stringContaining("switched to unrestricted access"),
  });
  expect(listed.items.find((item) => item.id === permissionId)?.resolvedAt).toEqual(expect.any(String));
});

it("hands the new policy to the loop that is already driving", async () => {
  const { sessionId } = await parkedApproval("tier-live-policy-project");
  const control = vi.spyOn(runtimeFacade, "controlCommand");
  const switched = await patchTier(sessionId, { permissionTier: "unrestricted" });
  const calls = control.mock.calls.map(([input], index) => ({
    input,
    result: control.mock.results[index],
  }));
  control.mockRestore();

  expect(switched.status).toBe(200);
  const call = calls.find(({ input }) => input.operation === "session_policy");
  
  
  expect(call?.input.payload).toEqual({
    access: "workspaceWrite",
    unrestricted: true,
    approval: "never",
    rules: [{ pattern: "*", action: "allow" }],
  });
  
  
  await expect(
    (call?.result as { value: Promise<unknown> } | undefined)?.value,
  ).resolves.toMatchObject({ applied: false });
});

it("keeps an approval open when the tier change does not skip approvals", async () => {
  const { sessionId, permissionId } = await parkedApproval("tier-override-project");

  const switched = await patchTier(sessionId, { permissionOverrides: { task: "deny" } });
  expect(switched.status).toBe(200);

  const listed = await permissionList(sessionId);
  expect(listed.items.find((item) => item.id === permissionId)).toMatchObject({
    action: "ask",
    userReply: null,
    resolvedAt: null,
  });
});

it("leaves a review that never parked a Run for its own answer", async () => {
  const { sessionId, permissionId } = await parkedApproval("tier-review-project", { resumeToken: false });

  const switched = await patchTier(sessionId, { permissionTier: "unrestricted" });
  expect(switched.status).toBe(200);

  const listed = await permissionList(sessionId);
  expect(listed.items.find((item) => item.id === permissionId)).toMatchObject({
    action: "ask",
    userReply: null,
    resolvedAt: null,
  });
});
