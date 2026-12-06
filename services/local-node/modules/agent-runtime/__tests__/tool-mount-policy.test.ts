import { describe, expect, it } from "vitest";
import type { AgentProfile, AgentSession } from "../contracts.js";
import {
  flowRoleMount,
  isToolMountedForSession,
  modelCanUseTool,
  profileCanUseTool,
} from "../tool-mount-policy.js";

function sessionWithMode(
  mode: "chat" | "plan" | "goal",
  planStatus?: string,
): AgentSession {
  return {
    id: "s1",
    parentSessionId: null,
    profileId: "synax",
    sessionMetadata: { mode, ...(planStatus ? { plan: { status: planStatus } } : {}) },
  } as unknown as AgentSession;
}

describe("tool mount policy", () => {
  it('does not give a scoped merge worker native, MCP, skill or mountAllTools escapes', () => {
    const profile = { id: 'git-merge-worker', allowedCapabilities: ['git.merge.worker.read'], mountAllTools: true } as AgentProfile;
    expect(modelCanUseTool(profile, { id: 'git.merge.worker.read', category: 'read' })).toBe(true);
    for (const tool of [
      { id: 'agent.execute', category: 'task' }, { id: 'agent.discover', category: 'read' },
      { id: 'bash', category: 'shell' }, { id: 'file.write', category: 'write' },
      { id: 'command.manage', category: 'context' },
      { id: 'unbound.mcp', category: 'mcp' }, { id: 'skill.load', category: 'skill' },
      { id: 'work.checkpoint', category: 'task' }, { id: 'presentation.select', category: 'task' },
    ]) {
      expect(modelCanUseTool(profile, tool), tool.id).toBe(false);
      expect(profileCanUseTool(profile, tool), tool.id).toBe(false);
    }
  });
  it("mounts writes and execution while the session is in plan mode", () => {
    for (const id of [
      "webSearch",
      "design.write",
      "design.preview",
      "file.write",
      "file.generate",
      "file.delete",
      "bash",
      "run",
      "python.run",
    ]) {
      expect(isToolMountedForSession(sessionWithMode("plan"), { id }), id).toBe(
        true,
      );
    }
    expect(isToolMountedForSession(sessionWithMode("plan"), { id: "plan.propose" })).toBe(true);
    expect(isToolMountedForSession(sessionWithMode("plan"), { id: "plan.execute" })).toBe(true);
    expect(isToolMountedForSession(sessionWithMode("chat"), { id: "plan.propose" })).toBe(true);
    expect(isToolMountedForSession(sessionWithMode("chat"), { id: "file.write" })).toBe(true);
    
    expect(
      isToolMountedForSession(sessionWithMode("plan"), { id: "verification.run" }),
    ).toBe(false);
  });

  it("keeps webSearch mounted in goal mode before and after plan approval", () => {
    const webSearch = { id: "webSearch" };
    expect(
      isToolMountedForSession(sessionWithMode("goal", "draft"), webSearch),
    ).toBe(true);
    expect(
      isToolMountedForSession(sessionWithMode("goal", "approved"), webSearch),
    ).toBe(true);
  });

  it("hides subagent delegation when the session task override is denied", () => {
    const session = sessionWithMode("chat");
    session.sessionMetadata = {
      ...session.sessionMetadata,
      permissionOverrides: { task: "deny" },
    };
    expect(
      isToolMountedForSession(session, { id: "subagent.delegate" }),
    ).toBe(false);
    expect(isToolMountedForSession(session, { id: "task.create" })).toBe(true);
  });
});

describe("peer.peek mount (design 2026-12-01 §2.3)", () => {
  const flowSession = (role: "member" | "executor") => ({
    id: `s_${role}`, parentSessionId: null, profileId: "synax",
    sessionMetadata: { flow: { channelId: "ch", agentId: "ag_a", role } },
  }) as unknown as AgentSession;

  it("mounts for a member and never for an executor or a non-flow session", () => {
    expect(flowRoleMount(flowSession("member"), "peer.peek")).toBe(true);
    expect(flowRoleMount(flowSession("executor"), "peer.peek")).toBe(false);
    expect(flowRoleMount(sessionWithMode("chat"), "peer.peek")).toBe(false);
  });
});
