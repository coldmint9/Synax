import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { artifactsRoutes } from "./artifacts.js";
import { agentRuntimeStore } from "../../../modules/agent-runtime/session-store.js";
import { agentSessionRuntime } from "../../../modules/agent-runtime/session-runtime.js";
import {
  explorerSessionInput,
  resetAgentRuntimeFixtures,
} from "../../../modules/agent-runtime/__tests__/agent-runtime-fixtures.js";

import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import {
  restartTestRuntime,
  selectV3TestHistory,
} from "../../../../test-fixtures/rust-runtime.js";

selectV3TestHistory();

function app() {
  const routes = new Hono();
  routes.route("/", artifactsRoutes);
  return routes;
}

async function indexed(): Promise<{
  sessionIds: string[];
  superSessionIds: string[];
}> {
  const response = await app().request("/sessions/background-tasks");
  expect(response.status).toBe(200);
  return (await response.json()) as {
    sessionIds: string[];
    superSessionIds: string[];
  };
}


async function settledSession(metadata: Record<string, unknown>) {
  const session = agentSessionRuntime.create(explorerSessionInput);
  agentRuntimeStore.updateSession(session.id, { status: "completed", activeRunId: null });
  agentRuntimeStore.updateSessionMetadata(session.id, metadata);
  
  await agentRuntimeStore.flushSession(session.id);
  return session;
}

function watch(sessionId: string, overrides: Record<string, unknown> = {}) {
  return {
    backgroundTaskWatch: {
      sessionId,
      runId: "run-parked",
      processId: "term-without-lease",
      nextStep: "Report the build result",
      workId: null,
      planRevision: null,
      executionId: null,
      ...overrides,
    },
  };
}

function superWorkspace(sessionId: string, phase: string, nodeStatuses: string[]) {
  return {
    superWorkspace: {
      sessionId,
      rev: 2,
      updatedAt: "2026-11-27T08:18:22.676Z",
      runs: [
        {
          id: `super:${sessionId}:2`,
          sessionId,
          rev: 3,
          phase,
          maxNodes: 20,
          maxConcurrent: 12,
          edges: [],
          verifyNodeId: null,
          createdAt: "2026-11-27T08:18:22.676Z",
          updatedAt: "2026-11-27T08:18:22.912Z",
          nodes: nodeStatuses.map((status, index) => ({
            id: `node-${index}`,
            status,
            taskType: "implement",
            depth: 0,
            messages: 0,
          })),
        },
      ],
    },
  };
}

describe("GET /sessions/background-tasks", () => {
  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
  });

  it("lists a settled session whose follow-up watch is still pending", async () => {
    const session = await settledSession({});
    agentRuntimeStore.updateSessionMetadata(session.id, watch(session.id));
    await agentRuntimeStore.flushSession(session.id);

    expect((await indexed()).sessionIds).toContain(session.id);
  });

  it("drops the session once its watch is cancelled or paused", async () => {
    const cancelled = await settledSession({});
    agentRuntimeStore.updateSessionMetadata(
      cancelled.id,
      watch(cancelled.id, { cancelled: true }),
    );
    const paused = await settledSession({});
    agentRuntimeStore.updateSessionMetadata(paused.id, watch(paused.id, { paused: true }));
    const none = await settledSession({});
    await Promise.all(
      [cancelled, paused, none].map((session) => agentRuntimeStore.flushSession(session.id)),
    );

    const { sessionIds } = await indexed();
    expect(sessionIds).not.toContain(cancelled.id);
    expect(sessionIds).not.toContain(paused.id);
    
    expect(sessionIds).not.toContain(none.id);
  });

  it("reports a settled session whose Super run still works, not as a task watch", async () => {
    const live = await settledSession({});
    agentRuntimeStore.updateSessionMetadata(
      live.id,
      superWorkspace(live.id, "running", ["completed", "running"]),
    );
    await agentRuntimeStore.flushSession(live.id);

    const { sessionIds, superSessionIds } = await indexed();
    expect(superSessionIds).toContain(live.id);
    
    expect(sessionIds).not.toContain(live.id);
  });

  it("reads only the sparse view and tracks status changes after restart", async () => {
    const session = await settledSession({});
    const workspace = superWorkspace(session.id, "running", ["running"]);
    agentRuntimeStore.updateSessionMetadata(session.id, { ...watch(session.id), ...workspace });
    await agentRuntimeStore.flushSession(session.id);

    const fullList = vi.spyOn(runtimeSessionControl, "listSessionProjection")
      .mockRejectedValue(new Error("background activity must never read a full list"));
    const expected = { sessionIds: [session.id], superSessionIds: [session.id] };
    try {
      expect(await indexed()).toEqual(expected);
      await restartTestRuntime();
      await expect.poll(indexed).toEqual(expected);

      agentRuntimeStore.updateSessionMetadata(session.id, {
        ...watch(session.id, { paused: true }),
        ...superWorkspace(session.id, "done", ["completed"]),
      });
      await agentRuntimeStore.flushSession(session.id);
      expect(await indexed()).toEqual({ sessionIds: [], superSessionIds: [] });
      expect(fullList).not.toHaveBeenCalled();
    } finally {
      fullList.mockRestore();
    }
  });

  it("leaves a finished Super run out of the index", async () => {
    const done = await settledSession({});
    agentRuntimeStore.updateSessionMetadata(
      done.id,
      superWorkspace(done.id, "done", ["completed", "completed"]),
    );
    await agentRuntimeStore.flushSession(done.id);

    const { superSessionIds } = await indexed();
    expect(superSessionIds).not.toContain(done.id);
  });
});
