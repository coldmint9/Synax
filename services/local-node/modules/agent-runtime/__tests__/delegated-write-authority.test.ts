








import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { toolRegistry } from "../tool-registry.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { controlToolError } from "../control-policy.js";
import {
  projectRunOrigin,
  readRunOrigin,
  resolveExecutionAuthority,
} from "../session-authority-policy.js";
import { SUBAGENT_CONTROL_METADATA_KEY } from "../subagent-control-broker.js";
import { nowIso } from "../runtime-ids.js";

const SUSPENDED =
  "The controlling session is not running; execution is suspended.";
const WRITES_SUSPENDED = "Parent is not running; child writes are suspended.";
const projectId = "project-alpha";
const workspaceRoot = fs.realpathSync(process.cwd());

function childCapabilities(capabilities: string[]) {
  return {
    version: 1 as const,
    workspaceRoot,
    profile: {
      name: "delegated child",
      description: "Delegated work",
      instructions: "Complete the delegated task.",
      access: "inherit" as const,
    },
    capabilities,
  };
}

function tree() {
  const parent = agentSessionRuntime.create({
    projectId,
    profileId: "synax",
    prompt: "Coordinate the work.",
    workDir: workspaceRoot,
    permissionTier: "unrestricted",
    sessionMetadata: { mode: "chat" },
  });
  const child = (name: string, parentId = parent.id) =>
    agentSessionRuntime.create({
      projectId,
      profileId: "subagent",
      parentSessionId: parentId,
      prompt: name,
      workDir: workspaceRoot,
      permissionTier: "unrestricted",
      sessionMetadata: {
        mode: "chat",
        subagentName: name,
        subagentProfile: {
          ...childCapabilities(["file.read", "file.write", "rg"]),
          parentSessionId: parentId,
        },
      },
    });
  return { parent, child };
}

function asyncControl(parentId: string, childId: string, terminal = false) {
  return {
    schema: 1,
    taskId: `task-${childId}`,
    parentSessionId: parentId,
    childSessionId: childId,
    joinMode: "async" as const,
    phase: "running",
    status: terminal ? "completed" : "running",
    revision: 2,
    eventSeq: 1,
    summary: null,
    error: null,
    terminal,
    updatedAt: nowIso(),
    consumedSeq: 0,
    summaryDeliveredSeq: 0,
    payloadHash: "a".repeat(64),
  };
}

describe("delegated write authority", () => {
  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
    ensureSynaxAgentRegistered();
  });

  it("keeps a user-continued child writing after the parent's turn ended", async () => {
    const { parent, child } = tree();
    const session = child("fix the failing test");
    store.updateSession(parent.id, { status: "completed" });
    projectRunOrigin(session.id, "user");

    expect(controlToolError(store.getSession(session.id), { id: "file.read" })).toBeNull();
    expect(resolveExecutionAuthority(store.getSession(session.id))).toMatchObject({
      authorized: true,
      source: "user",
    });
    
    const call = await toolRegistry.execute(session.id, "file.write", { path: "", content: "" });
    expect(call.record.error ?? "").not.toContain(WRITES_SUSPENDED);
    expect(call.record.error ?? "").toContain("file.write");
  });

  it("still suspends a child whose supervisor went idle", async () => {
    const { parent, child } = tree();
    const session = child("fix the failing test");
    store.updateSession(parent.id, { status: "completed" });

    expect(controlToolError(store.getSession(session.id), { id: "file.read" })).toBe(SUSPENDED);
    const call = await toolRegistry.execute(session.id, "file.write", { path: "a.txt", content: "x" });
    expect(call.record.error).toBe(SUSPENDED);
    expect(resolveExecutionAuthority(store.getSession(session.id)).source).toBeNull();
  });

  it("does not let a stop older than the parent's current run suspend children", () => {
    const { parent, child } = tree();
    const session = child("fix the failing test");
    
    
    store.updateSessionMetadata(parent.id, {
      manualStop: {
        at: "2026-11-23T01:21:29.714Z",
        reason: "User requested session stop.",
      },
    });
    const run = store.appendRun({
      id: "run-current",
      sessionId: parent.id,
      status: "running",
      startedAt: "2026-11-23T01:21:33.604Z",
      completedAt: null,
      triggerMessageId: null,
      currentStep: 0,
      model: null,
      stopReason: null,
      metadata: {},
    });
    store.updateSession(parent.id, { status: "running", activeRunId: run.id });

    expect(resolveExecutionAuthority(store.getSession(session.id))).toMatchObject({
      authorized: true,
      source: "parent-run",
    });
    expect(controlToolError(store.getSession(session.id), { id: "file.read" })).toBeNull();
  });

  it("keeps suspending a child when the stop landed after the parent's run started", () => {
    const { parent, child } = tree();
    const session = child("fix the failing test");
    const run = store.appendRun({
      id: "run-current",
      sessionId: parent.id,
      status: "running",
      startedAt: "2026-11-23T01:21:20.000Z",
      completedAt: null,
      triggerMessageId: null,
      currentStep: 0,
      model: null,
      stopReason: null,
      metadata: {},
    });
    store.updateSession(parent.id, { status: "running", activeRunId: run.id });
    store.updateSessionMetadata(parent.id, {
      manualStop: {
        at: "2026-11-23T01:21:29.714Z",
        reason: "User requested session stop.",
      },
    });

    expect(resolveExecutionAuthority(store.getSession(session.id))).toMatchObject({
      authorized: false,
      source: null,
    });
    expect(controlToolError(store.getSession(session.id), { id: "file.read" })).toBe(SUSPENDED);
  });

  it("authorizes a nested child by the parent that drives it, not the primary", async () => {
    const { parent, child } = tree();
    const middle = child("coordinate the sub-task");
    const grandChild = child("do the sub-task", middle.id);
    store.updateSession(parent.id, { status: "completed" });
    store.updateSession(middle.id, { status: "running" });

    expect(resolveExecutionAuthority(store.getSession(grandChild.id))).toMatchObject({
      authorized: true,
      source: "parent-run",
      parentId: middle.id,
    });
    expect(controlToolError(store.getSession(grandChild.id), { id: "file.read" })).toBeNull();
  });

  it("suspends a child when its own parent idles, even if the primary is busy", async () => {
    const { parent, child } = tree();
    const middle = child("coordinate the sub-task");
    const grandChild = child("do the sub-task", middle.id);
    store.updateSession(parent.id, { status: "running" });
    store.updateSession(middle.id, { status: "completed" });

    expect(resolveExecutionAuthority(store.getSession(grandChild.id)).authorized).toBe(false);
    expect(controlToolError(store.getSession(grandChild.id), { id: "file.read" })).toBe(SUSPENDED);
  });

  it("keeps an async-released task working once its parent completed", async () => {
    const { parent, child } = tree();
    const session = child("run the migration");
    store.updateSessionMetadata(session.id, {
      [SUBAGENT_CONTROL_METADATA_KEY]: asyncControl(parent.id, session.id),
    });
    store.updateSession(parent.id, { status: "completed" });

    expect(resolveExecutionAuthority(store.getSession(session.id))).toMatchObject({
      authorized: true,
      source: "async-release",
    });
    expect(controlToolError(store.getSession(session.id), { id: "file.read" })).toBeNull();
  });

  it("does not resurrect a fenced or settled task through a stale release", async () => {
    const { parent, child } = tree();
    const fenced = child("run the migration");
    store.updateSessionMetadata(fenced.id, {
      [SUBAGENT_CONTROL_METADATA_KEY]: asyncControl(parent.id, fenced.id),
      runtimeControl: { state: "stopping", runId: null, reason: "Stopped by user." },
    });
    const settled = child("report the migration");
    store.updateSessionMetadata(settled.id, {
      [SUBAGENT_CONTROL_METADATA_KEY]: asyncControl(parent.id, settled.id, true),
    });
    store.updateSession(parent.id, { status: "completed" });

    expect(resolveExecutionAuthority(store.getSession(fenced.id)).authorized).toBe(false);
    expect(resolveExecutionAuthority(store.getSession(settled.id)).authorized).toBe(false);
  });

  it("defaults an unmarked Run to agent authority and lets the next Run overwrite it", () => {
    const { parent, child } = tree();
    const session = child("fix the failing test");
    store.updateSession(parent.id, { status: "completed" });

    expect(readRunOrigin(store.getSession(session.id))).toBe("agent");
    projectRunOrigin(session.id, "user");
    expect(readRunOrigin(store.getSession(session.id))).toBe("user");
    
    projectRunOrigin(session.id, "agent");
    expect(readRunOrigin(store.getSession(session.id))).toBe("agent");
    expect(resolveExecutionAuthority(store.getSession(session.id)).authorized).toBe(false);
  });

  it("never gates a primary session on its own origin", () => {
    const { parent } = tree();
    store.updateSession(parent.id, { status: "completed" });

    expect(resolveExecutionAuthority(store.getSession(parent.id))).toMatchObject({
      authorized: true,
      source: "root",
      parentId: null,
    });
    expect(controlToolError(store.getSession(parent.id), { id: "file.read" })).toBeNull();
  });
});
