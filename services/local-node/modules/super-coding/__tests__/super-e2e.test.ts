import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SUPER_CONTINUATION_PREFIX,
  type SuperGraph,
} from "../../../../../packages/contracts/super-coding.js";
import {
  plannerSessionInput,
  resetAgentRuntimeFixtures,
} from "../../agent-runtime/__tests__/agent-runtime-fixtures.js";
import { synaxAgent } from "../../agent-runtime/synax/synax-agent.js";
import { runtimeBus, type RuntimeBusEvent } from "../../agent-runtime/runtime-bus.js";
import { agentSessionRuntime } from "../../agent-runtime/session-runtime.js";
import { agentRuntimeStore } from "../../agent-runtime/session-store.js";
import { inputQueueRuntime } from "../../agent-runtime/input-queue-runtime.js";
import { runCoordinator } from "../../agent-runtime/run-coordinator.js";
import * as subagentOrchestrator from "../../agent-runtime/subagent-orchestrator.js";
import { toolRegistry } from "../../agent-runtime/tool-registry.js";
import { getSuperCodingService } from "../../../composition/super-coding.js";
import { agentRuntimeRoutes } from "../../../transport/http/agent-runtime/index.js";

async function post(path: string, body: unknown) {
  return agentRuntimeRoutes.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("super orchestration end to end", () => {
  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
  });

  it("plans a graph, streams it, refuses an unreachable message target and refuses premature close", async () => {
    synaxAgent.register();
    const session = agentSessionRuntime.create({
      ...plannerSessionInput,
      profileId: "synax",
      prompt: "orchestrate a bounded slice",
    });
    const events: RuntimeBusEvent[] = [];
    const unsubscribe = runtimeBus.subscribe((event) => {
      if (event.sessionId === session.id) events.push(event);
    });

    try {
      const service = getSuperCodingService();
      const planned = await service.plan({
        sessionId: session.id,
        nodes: [
          {
            id: "explore",
            title: "探索 runtime",
            taskType: "explore",
            objective: "列出可复用接口",
            deliverable: "接口清单",
          },
          {
            id: "impl",
            title: "实现领域层",
            taskType: "implement",
            objective: "实现准入与归档",
            deliverable: "纯函数",
            requires: ["explore"],
          },
        ],
      });
      expect(planned.ok).toBe(true);
      expect(planned.graph?.nodes.map((node) => node.id)).toEqual([
        "explore",
        "impl",
      ]);

      
      expect(events.map((event) => event.type)).toContain("super.snapshot");

      
      const snapshot = await agentRuntimeRoutes.request(
        `/sessions/${session.id}/super`,
      );
      expect(snapshot.status).toBe(200);
      const snapshotBody = (await snapshot.json()) as {
        graph: {
          rev: number;
          phase: string;
          nodes: Array<{ id: string; status: string }>;
          edges: Array<{ from: string; to: string }>;
        };
      };
      expect(snapshotBody.graph.nodes).toHaveLength(2);
      expect(snapshotBody.graph.edges).toEqual([
        expect.objectContaining({ from: "explore", to: "impl" }),
      ]);

      
      const premature = await post(`/sessions/${session.id}/super/commands`, {
        kind: "node.message",
        nodeId: "ghost",
        text: "先看 runtime",
      });
      expect(premature.status).toBe(200);
      expect(await premature.json()).toMatchObject({
        ok: false,
        code: "NODE_NOT_FOUND",
      });

      
      const channel = await agentRuntimeRoutes.request(
        `/sessions/${session.id}/super/channels/explore/messages`,
      );
      expect(channel.status).toBe(200);
      expect(await channel.json()).toEqual({ items: [] });

      const missingChannel = await agentRuntimeRoutes.request(
        `/sessions/${session.id}/super/channels/ghost/messages`,
      );
      expect(missingChannel.status).toBe(404);

      
      const closed = await post(`/sessions/${session.id}/super/commands`, {
        kind: "graph.close",
      });
      expect(closed.status).toBe(200);
      const closedBody = (await closed.json()) as {
        ok: boolean;
        code?: string;
        graph: {
          verifyNodeId: string | null;
          nodes: Array<{ id: string; status: string }>;
        };
      };
      expect(closedBody).toMatchObject({ ok: false, code: "WORK_PENDING" });
      expect(closedBody.graph.verifyNodeId).toBeNull();
      expect(closedBody.graph.nodes.some((node) => node.status === "queued")).toBe(true);

      
      const closedAgain = await post(
        `/sessions/${session.id}/super/commands`,
        { kind: "graph.close" },
      );
      const againBody = (await closedAgain.json()) as {
        ok: boolean;
        code?: string;
        graph: { verifyNodeId: string | null };
      };
      expect(againBody).toMatchObject({ ok: false, code: "WORK_PENDING" });
      expect(againBody.graph.verifyNodeId).toBeNull();

      
      const stopped = await post(`/sessions/${session.id}/super/commands`, {
        kind: "graph.stop",
      });
      expect(stopped.status).toBe(200);
      const stoppedBody = (await stopped.json()) as {
        ok: boolean;
        graph: { phase: string };
      };
      expect(stoppedBody.ok).toBe(true);
      expect(stoppedBody.graph.phase).toBe("stopped");

      
      const cleared = await post(`/sessions/${session.id}/super/commands`, {
        kind: "graph.clear",
      });
      expect(cleared.status).toBe(200);
      expect(await cleared.json()).toEqual({ ok: true });
      const afterClear = await agentRuntimeRoutes.request(
        `/sessions/${session.id}/super`,
      );
      expect(await afterClear.json()).toEqual({ graph: null, runs: [] });
      expect(events.map((event) => event.type)).toContain("super.cleared");

      const clearedAgain = await post(
        `/sessions/${session.id}/super/commands`,
        { kind: "graph.clear" },
      );
      expect(await clearedAgain.json()).toEqual({ ok: true });
    } finally {
      unsubscribe();
    }
  });

  it.each(["chat", "goal"] as const)("continues an existing graph through verification after switching to %s", async (mode) => {
    const session = agentSessionRuntime.create({
      ...plannerSessionInput,
      profileId: "synax",
      permissionTier: "unrestricted",
      sessionMetadata: { mode: "super" },
    });
    agentRuntimeStore.updateSession(session.id, { status: "completed" });
    const children = new Map<string, () => void>();
    const runner = vi.spyOn(subagentOrchestrator, "runChildToCompletion").mockImplementation(
      (childSessionId, spec) => new Promise((resolve) => {
        agentRuntimeStore.updateSession(childSessionId, { status: "running" });
        children.set(childSessionId, () => {
          agentRuntimeStore.updateSession(childSessionId, { status: "completed" });
          resolve({
            childSessionId,
            spec,
            status: "completed",
            summary: "Delivered",
            error: null,
          });
        });
      }),
    );
    const dispatch = vi.spyOn(runCoordinator, "dispatchQueuedInput").mockResolvedValue(true);
    const graph = () =>
      agentRuntimeStore.getSession(session.id).sessionMetadata?.superGraph as SuperGraph;
    const service = getSuperCodingService();

    try {
      const planned = await service.plan({
        sessionId: session.id,
        nodes: [
          {
            id: "first",
            title: "Explore",
            taskType: "explore",
            objective: "Inspect files",
            deliverable: "Notes",
          },
          {
            id: "second",
            title: "Implement",
            taskType: "implement",
            objective: "Use the notes",
            deliverable: "Change",
            requires: ["first"],
          },
        ],
      });
      expect(planned.ok).toBe(true);
      expect((await service.advance(session.id)).ok).toBe(true);
      const before = graph();
      const [first, second] = before.nodes;
      expect(first.status).toBe("running");
      expect(second.status).toBe("queued");

      const response = await agentRuntimeRoutes.request(`/sessions/${session.id}/mode`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        deferred: false,
        session: { sessionMetadata: { mode } },
      });
      expect(graph()).toEqual(before);

      const toolIds = () => toolRegistry.listForSession(session.id).map((tool) => tool.id);
      expect(toolIds()).toContain("super.close");
      expect(toolIds()).not.toContain("super.plan");
      expect(synaxAgent.buildRuntimeStateSection(agentRuntimeStore.getSession(session.id))).toContain(before.id);

      children.get(first.childSessionId!)!();
      await vi.waitFor(() => expect(graph().nodes[1].status).toBe("running"));
      children.get(graph().nodes[1].childSessionId!)!();
      await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
      const queue = await inputQueueRuntime.snapshot(session.id);
      expect(queue.items[0]).toMatchObject({
        messageSource: "system_injection",
        message: expect.stringContaining(SUPER_CONTINUATION_PREFIX),
      });
      expect(queue.items[0]?.message).toContain("super.close");

      const close = await toolRegistry.execute(session.id, "super.close", { runId: before.id });
      expect(close.toolResult?.result).toMatchObject({ ok: true });
      const verifier = graph().nodes.find((node) => node.id === graph().verifyNodeId);
      expect(verifier?.status).toBe("running");
      children.get(verifier!.childSessionId!)!();
      await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
      expect(graph().phase).toBe("done");
      expect(toolIds()).not.toContain("super.close");
      expect(agentRuntimeStore.getSession(session.id).sessionMetadata?.mode).toBe(mode);
    } finally {
      runner.mockRestore();
      dispatch.mockRestore();
    }
  });
});
