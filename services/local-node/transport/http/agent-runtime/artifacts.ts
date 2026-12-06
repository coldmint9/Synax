import { updateTaskWatch } from "../../../modules/agent-runtime/background-task-supervisor.js";
import { Hono } from "hono";
import type { AgentSession } from "../../../modules/agent-runtime/contracts.js";
import { agentRuntimeStore, agentSessionRuntime } from "../../../modules/agent-runtime/index.js";
import { restorePlanArtifact } from "../../../modules/agent-runtime/plan-artifact-store.js";
import { liveBackgroundLeaseSessionIds } from "../../../modules/agent-runtime/process-ownership.js";
import { liveAsyncCommandSessionIds } from "../../../modules/agent-runtime/session-async-commands.js";
import { deleteSessionBackgroundProcess, listSessionBackgroundProcesses, sessionHasLiveAsyncCommand, stopSessionBackgroundProcess } from "../../../modules/agent-runtime/session-background-processes.js";
import { runtimeHistory } from "../../../modules/agent-runtime/sidecar/runtime-history.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { projectToolCallForWire, runtimeRoute } from "./shared.js";

const routes = new Hono();

runtimeRoute(routes, "GET", "/sessions/:sessionId/plans", async (c) => {
  return c.json({
    plans: await runtimeHistory.listHistoryObjects(
      c.req.param("sessionId"),
      "list_plans",
    ),
  });
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/plans/:revision", async (c) => {
  {
    const revision = Number(c.req.param("revision"));
    if (!Number.isInteger(revision) || revision < 1)
      return c.json(
        { error: "Plan revision must be a positive integer." },
        400,
      );
    const plan = (
      await runtimeHistory.listHistoryObjects(
        c.req.param("sessionId"),
        "list_plans",
      )
    ).find(
      (item) =>
        (
          item as {
            revision?: unknown;
          }
        ).revision === revision,
    );
    return plan
      ? c.json({ plan })
      : c.json({ error: "Plan revision not found." }, 404);
  }
});
runtimeRoute(routes, "POST", "/sessions/:sessionId/plans/:revision/restore", async (c) => {
  const session = agentSessionRuntime.get(c.req.param("sessionId"));
  const revision = Number(c.req.param("revision"));
  if (!Number.isInteger(revision) || revision < 1)
    return c.json(
      { error: "Plan revision must be a positive integer." },
      400,
    );
  if (
    session.parentSessionId ||
    session.activeRunId ||
    ["running", "waiting_input", "waiting_permission"].includes(
      session.status,
    )
  )
    return c.json(
      { error: "Stop the session before restoring a plan revision." },
      409,
    );
  const plan = restorePlanArtifact(session.id, revision);
  const goalMode = session.sessionMetadata?.mode === "goal";

  const metadataPatch = {
    mode: goalMode ? "goal" : "chat",
    plan: { ...plan, status: "draft" },
  };
  const updated = (await runtimeSessionControl.sessionPatch(
    session.id,
    `plan-restore:${session.id}:${revision}`,
    { sessionMetadata: metadataPatch },
  )) as AgentSession;
  return c.json({ plan, session: updated });
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/artifacts", async (c) => {
  agentSessionRuntime.get(c.req.param("sessionId"));
  return c.json({
    items: await runtimeHistory.listHistoryObjects(
      c.req.param("sessionId"),
      "list_artifacts",
    ),
  });
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/tool-calls", async (c) => {
  const sessionId = c.req.param("sessionId");
  agentSessionRuntime.get(sessionId);
  await agentRuntimeStore.flushSession(sessionId);
  return c.json({
    items: (
      await runtimeHistory.listHistoryObjects(
        sessionId,
        "list_tool_calls",
      )
    ).map((item) => projectToolCallForWire(item as never)),
  });
});
runtimeRoute(routes, "POST", "/sessions/:sessionId/task-watch/:runId/:action", async (c) => {
  const { sessionId, runId, action } = c.req.param();
  if (action !== "pause" && action !== "resume" && action !== "cancel")
    return c.json({ error: "Unknown task watch action." }, 400);
  await updateTaskWatch(sessionId, runId, action);
  return c.json({ items: await listSessionBackgroundProcesses(sessionId) });
});







runtimeRoute(routes, "GET", "/sessions/background-tasks", async (c) => {
  const [{ sessionIds, superSessionIds }, asyncSessionIds] = await Promise.all([
    runtimeSessionControl.sessionBackgroundActivity(),
    liveAsyncSessions(),
  ]);
  return c.json({
    sessionIds: [...new Set([...liveBackgroundLeaseSessionIds(), ...asyncSessionIds, ...sessionIds])],
    superSessionIds,
  });
});

async function liveAsyncSessions(): Promise<string[]> {
  const ids: string[] = [];
  for (const id of liveAsyncCommandSessionIds()) {
    if (await sessionHasLiveAsyncCommand(id)) ids.push(id);
  }
  return ids;
}
runtimeRoute(routes, "GET", "/sessions/:sessionId/processes", async (c) => {
  return c.json({
    items: await listSessionBackgroundProcesses(c.req.param("sessionId")),
  });
});
runtimeRoute(routes, "POST", "/sessions/:sessionId/processes/:processId/stop", async (c) => {
  await stopSessionBackgroundProcess(
    c.req.param("sessionId"),
    c.req.param("processId"),
  );
  return c.json({
    items: await listSessionBackgroundProcesses(c.req.param("sessionId")),
  });
});
runtimeRoute(routes, "DELETE", "/sessions/:sessionId/processes/:processId", async (c) => {
  await deleteSessionBackgroundProcess(
    c.req.param("sessionId"),
    c.req.param("processId"),
  );
  return c.json({
    items: await listSessionBackgroundProcesses(c.req.param("sessionId")),
  });
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/todos", async (c) => {
  const sessionId = c.req.param("sessionId");
  {
    const events = (await runtimeHistory.listHistoryObjects(
      sessionId,
      "list_events",
    )) as Array<{
      type?: string;
      payload?: {
        tasks?: unknown;
      };
    }>;
    const latestTaskEvent = [...events]
      .reverse()
      .find((event) => event.type === "task_state_updated");
    const tasks = Array.isArray(latestTaskEvent?.payload?.tasks)
      ? (latestTaskEvent.payload.tasks as Array<{
          id: string;
          subject: string;
          status: string;
        }>)
      : [];
    return c.json({
      items: tasks
        .filter((task) => task.status !== "deleted")
        .map((task) => ({
          id: task.id,
          label: task.subject,
          status: task.status === "completed" ? "done" : task.status,
        })),
    });
  }
});

export const artifactsRoutes = routes;
