import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore } from "../session-store.js";
import { RunCoordinator } from "../run-coordinator.js";
import { runChildToCompletion } from "../subagent-orchestrator.js";
import {
  plannerSessionInput,
  explorerSessionInput,
  resetAgentRuntimeFixtures,
} from "./agent-runtime-fixtures.js";

function tree() {
  const root = agentSessionRuntime.create(plannerSessionInput);
  const child = agentSessionRuntime.create({
    ...explorerSessionInput,
    parentSessionId: root.id,
  });
  const grandchild = agentSessionRuntime.create({
    ...explorerSessionInput,
    parentSessionId: child.id,
  });
  const sibling = agentSessionRuntime.create({
    ...explorerSessionInput,
    parentSessionId: root.id,
  });
  return { root, child, grandchild, sibling };
}

describe("subagent lifecycle controls", () => {
  beforeEach(async () => { await resetAgentRuntimeFixtures(); });

  it("exposes child stop and destroy through the session routes", async () => {
    const { agentRuntimeRoutes } =
      await import("../../../transport/http/agent-runtime/index.js");
    const { root, child, grandchild, sibling } = tree();
    const stopped = await agentRuntimeRoutes.request(
      `/sessions/${child.id}/cancel`,
      { method: "POST" },
    );
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toMatchObject({
      id: child.id,
      status: "interrupted",
    });
    expect(agentRuntimeStore.getSession(grandchild.id).status).toBe(
      "interrupted",
    );
    expect(agentRuntimeStore.getSession(root.id).status).toBe("running");
    expect(agentRuntimeStore.getSession(sibling.id).status).toBe("running");
    const deleted = await agentRuntimeRoutes.request(`/sessions/${child.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({
      ok: true,
      deletedSessionIds: expect.arrayContaining([child.id, grandchild.id]),
    });
    expect(agentRuntimeStore.getSession(root.id).childSessionIds).toEqual([
      sibling.id,
    ]);
  });

  it("cancels waiting and queued descendants while preserving completed results", async () => {
    const { root, child, grandchild, sibling } = tree();
    const paused = agentSessionRuntime.create({
      ...explorerSessionInput,
      parentSessionId: root.id,
    });
    agentRuntimeStore.updateSession(paused.id, { status: "interrupted" });
    agentRuntimeStore.updateSession(child.id, {
      status: "waiting_input",
      pendingResumeToken: "pending",
    });
    agentRuntimeStore.updateSession(grandchild.id, { status: "queued" });
    agentRuntimeStore.updateSession(sibling.id, {
      status: "completed",
      resultSummary: "Keep result",
    });
    const coordinator = new RunCoordinator({
      interrupt: vi.fn(async () => {}),
    });
    await coordinator.interrupt(root.id, "Stop parent", () =>
      agentSessionRuntime.interrupt(root.id),
    );
    for (const id of [root.id, child.id, grandchild.id, paused.id]) {
      expect(agentRuntimeStore.getSession(id)).toMatchObject({
        status: "interrupted",
        activeRunId: null,
        pendingResumeToken: null,
      });
      expect(
        agentRuntimeStore.getSession(id).sessionMetadata?.manualStop,
      ).toBeTruthy();
    }
    expect(agentRuntimeStore.getSession(sibling.id)).toMatchObject({
      status: "completed",
      resultSummary: "Keep result",
    });
    await runChildToCompletion(child.id, {
      profileId: "explorer",
      prompt: "task",
    });
  });

  it("stops independent subagents only when a history rewind asks for the tree", async () => {
    const { agentRuntimeRoutes } =
      await import("../../../transport/http/agent-runtime/index.js");
    const { root, child, sibling } = tree();
    agentRuntimeStore.updateSessionMetadata(child.id, {
      subagentLifecycle: "independent",
    });
    
    const stopped = await agentRuntimeRoutes.request(
      `/sessions/${root.id}/cancel`,
      { method: "POST" },
    );
    expect(stopped.status).toBe(200);
    expect(agentRuntimeStore.getSession(child.id).status).toBe("running");
    
    const rewind = await agentRuntimeRoutes.request(
      `/sessions/${root.id}/cancel`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ includeAgents: true }),
      },
    );
    expect(rewind.status).toBe(200);
    expect(agentRuntimeStore.getSession(child.id).status).toBe("interrupted");
    expect(agentRuntimeStore.getSession(sibling.id).status).toBe("interrupted");
  });

  it("does not allow new delegates during shutdown and deletes only after confirmation", async () => {
    const { root, child, grandchild, sibling } = tree();
    let confirm!: () => void;
    const coordinator = new RunCoordinator({
      interrupt: () =>
        new Promise<void>((resolve) => {
          confirm = resolve;
        }),
    });
    const stop = coordinator.interrupt(child.id, "Destroy child", () => {
      agentSessionRuntime.delete(child.id);
    });
    expect(agentRuntimeStore.tryGetSession(child.id)).toBeDefined();
    expect(() =>
      agentSessionRuntime.create({
        ...explorerSessionInput,
        parentSessionId: grandchild.id,
      }),
    ).toThrow(/stopping/);
    confirm();
    await stop;
    expect(agentRuntimeStore.tryGetSession(child.id)).toBeUndefined();
    expect(agentRuntimeStore.tryGetSession(grandchild.id)).toBeUndefined();
    expect(agentRuntimeStore.getSession(root.id).childSessionIds).toEqual([
      sibling.id,
    ]);
    expect(agentRuntimeStore.getSession(sibling.id).status).toBe("running");
  });
});
