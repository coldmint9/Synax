import { Hono } from "hono";
import type { Context } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import { BoundedEventWriter } from "../../../modules/realtime/bounded-event-writer.js";
import * as z from "zod/v4";
import { observationLifetime } from "../../../infrastructure/runtime/observation-lifetime.js";
import { SseEventType } from "../../../infrastructure/runtime/sse-events.js";
import type { AgentRun, AgentRunStreamChunk, RuntimeEvent } from "../../../modules/agent-runtime/contracts.js";
import { agentRuntimeStore, listEventsQuerySchema } from "../../../modules/agent-runtime/index.js";
import { runCoordinator } from "../../../modules/agent-runtime/run-coordinator.js";
import { isSessionEngineRun } from "../../../modules/agent-runtime/session-engine-lifecycle.js";
import { runtimeBus } from "../../../modules/agent-runtime/runtime-bus.js";
import { runtimeJournal, type RuntimeStreamRecord } from "../../../modules/agent-runtime/runtime-journal.js";
import { sessionLiveBus } from "../../../modules/agent-runtime/session-live-bus.js";
import { projectSessionState, projectRuntimeSessionEvent } from "../../../modules/agent-runtime/session-projection.js";
import { runtimeHistory } from "../../../modules/agent-runtime/sidecar/runtime-history.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { type RuntimeSessionTailEvent, type RuntimeSessionTailSnapshot } from "../../../modules/agent-runtime/sidecar/runtime-facade.js";
import { AGENT_RUNTIME_HEARTBEAT_MS, readJson, runtimeError, validationError, runtimeRoute } from "./shared.js";

const routes = new Hono();

function isEngineRunDocument(run: unknown): boolean {
  if (!run || typeof run !== "object") return false;
  const metadata = (run as { metadata?: unknown }).metadata;
  if (!metadata || typeof metadata !== "object") return false;
  return isSessionEngineRun({ metadata } as AgentRun);
}

function engineTailPayload(event: RuntimeSessionTailEvent): Record<string, unknown> {
  return event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
    ? (event.payload as Record<string, unknown>)
    : {};
}

function engineTailStepId(event: RuntimeSessionTailEvent): string | undefined {
  const payload = engineTailPayload(event);
  const step = payload.step;
  if (step && typeof step === "object" && typeof (step as { id?: unknown }).id === "string")
    return (step as { id: string }).id;
  return typeof payload.stepId === "string" ? payload.stepId : undefined;
}


function engineTailChunk(
  event: RuntimeSessionTailEvent,
  sessionId: string,
  runId: string,
  stepId?: string,
): AgentRunStreamChunk {
  const payload = engineTailPayload(event);
  const chunk: Record<string, unknown> = { type: event.kind, ...payload };
  if (event.kind === "done") {
    chunk.sessionId = payload.sessionId ?? sessionId;
    chunk.runId = payload.runId ?? runId;
  } else {
    if (chunk.runId === undefined && chunk.run === undefined) chunk.runId = runId;
    if (chunk.stepId === undefined && stepId !== undefined) chunk.stepId = stepId;
  }
  return chunk as AgentRunStreamChunk;
}

function engineTailState(
  state: RuntimeSessionTailSnapshot["state"],
  runId: string,
): RuntimeStreamRecord["state"] {
  const status =
    state === "queued"
      ? "queued"
      : state === "waiting"
        ? "waiting_input"
        : state === "finished"
          ? "completed"
          : "running";
  return {
    status,
    activeRunId: state === "finished" ? null : runId,
    pendingResumeToken: null,
    blockedReason: null,
    updatedAt: new Date().toISOString(),
  };
}


class EngineTailReset extends Error {}


async function streamEngineRunTail(
  stream: SSEStreamingApi,
  sessionId: string,
  runId: string,
  after: number,
  signal: AbortSignal,
): Promise<"finished" | "reset" | "aborted"> {
  let cursor = after;
  let stepId: string | undefined;
  try {
    await runtimeJournal.observeSessionTail(
      sessionId,
      runId,
      signal,
      async (snapshot) => {
        if (snapshot.reset) {
          if (snapshot.resumeAfter === undefined) {
            await stream.writeSSE({
              event: "realtime_reset",
              data: JSON.stringify({ runId, reason: "Live tail is unavailable." }),
            });
            throw new EngineTailReset();
          }
          cursor = snapshot.resumeAfter;
          stepId = undefined;
          await stream.writeSSE({
            event: "realtime_gap",
            id: String(cursor),
            data: JSON.stringify({ runId, cursor }),
          });
          return;
        }

        const writeRecord = async (id: number, chunk: AgentRunStreamChunk) => {
          const terminal = ["done", "run_completed", "run_failed"].includes(chunk.type);
          const state = snapshot.state === "finished" && !terminal ? "working" : snapshot.state;
          await stream.writeSSE({
            id: String(id),
            data: JSON.stringify({
              sequence: id,
              ...(id > cursor + 1 ? { previousSequence: cursor } : {}),
              sessionId,
              runId,
              chunk,
              state: engineTailState(state, runId),
            }),
          });
          cursor = id;
        };

        
        
        
        let text: { through: number; chunk: Extract<AgentRunStreamChunk, { type: "message_delta" }> } | undefined;
        for (const event of snapshot.events) {
          if (event.seq !== (text?.through ?? cursor) + 1)
            throw new Error("Run tail returned a noncontiguous event.");
          stepId = engineTailStepId(event) ?? stepId;
          const chunk = engineTailChunk(event, sessionId, runId, stepId);
          if (text && chunk.type === "message_delta" && chunk.stepId === text.chunk.stepId) {
            text.through = event.seq;
            text.chunk = { ...text.chunk, ...chunk, delta: text.chunk.delta + chunk.delta };
            continue;
          }
          if (text) {
            await writeRecord(text.through, text.chunk);
            text = undefined;
          }
          if (chunk.type === "message_delta") text = { through: event.seq, chunk };
          else await writeRecord(event.seq, chunk);
        }
        if (text) await writeRecord(text.through, text.chunk);
      },
      { after, resumeExpired: true },
    );
  } catch (error) {
    if (!(error instanceof EngineTailReset)) throw error;
    return "reset";
  }
  return signal.aborted ? "aborted" : "finished";
}

function observeRunResponse(
  c: Context,
  sessionId: string,
  runId: string,
  after = 0,
  realtime = false,
  engineRun = false,
) {
  return streamSSE(c, async (stream) => {
    const observer = new AbortController();
    const detach = () => observer.abort();
    c.req.raw.signal.addEventListener("abort", detach, { once: true });
    stream.onAbort(detach);
    if (c.req.raw.signal.aborted) detach();
    const heartbeat = setInterval(() => {
      if (!observer.signal.aborted)
        void stream
          .writeSSE({ event: SseEventType.Ping, data: String(Date.now()) })
          .catch(detach);
    }, AGENT_RUNTIME_HEARTBEAT_MS);
    try {
      if (realtime && engineRun) {
        const outcome = await streamEngineRunTail(
          stream,
          sessionId,
          runId,
          after,
          observer.signal,
        );
        if (outcome === "finished" && !observer.signal.aborted)
          await stream.writeSSE({ data: "[DONE]" });
        return;
      }
      if (realtime) {
        await stream.writeSSE({ event: "realtime_reset", data: JSON.stringify({ runId, reason: "Realtime replay unavailable; recover from the session snapshot." }) });
        return;
      }
      for await (const record of runCoordinator.observeRun(
        sessionId,
        runId,
        after,
        observer.signal,
      )) {
        await stream.writeSSE({
          id: String(record.sequence),
          data: JSON.stringify(record.chunk),
        });
      }
      if (!observer.signal.aborted) await stream.writeSSE({ data: "[DONE]" });
    } catch (error) {
      if (realtime && !observer.signal.aborted) {
        await stream.writeSSE({ event: "realtime_reset", data: JSON.stringify({ runId, reason: String(error) }) });
        return;
      }
      if (!observer.signal.aborted) throw error;
    } finally {
      detach();
      clearInterval(heartbeat);
      c.req.raw.signal.removeEventListener("abort", detach);
    }
  });
}
runtimeRoute(routes, "GET", "/sessions/:sessionId/runs/:runId/stream", async (c) => {
  const sessionId = c.req.param("sessionId");
  const runId = c.req.param("runId");
  const realtime = c.req.query("realtime") === "1";
  const [snapshot, runs] = await Promise.all([
    runtimeSessionControl.uiSnapshotAuthoritative(sessionId),
    runtimeHistory.listRunHistory(sessionId),
  ]);
  const run = [...runs, ...(snapshot.run ? [snapshot.run] : [])].find(
    (item) =>
      (
        item as {
          id?: unknown;
        }
      ).id === runId &&
      (
        item as {
          sessionId?: unknown;
        }
      ).sessionId === sessionId,
  );
  if (!run) return c.json({ error: "Run not found" }, 404);
  const engineRun = realtime && isEngineRunDocument(run);
  const after = z.coerce
    .number()
    .int()
    .min(0)
    .safeParse(c.req.query("after") ?? c.req.header("Last-Event-ID") ?? "0");
  if (!after.success) return validationError(c, after.error);
  return observeRunResponse(
    c,
    sessionId,
    runId,
    after.data,
    realtime,
    engineRun,
  );
});
routes.post("/sessions/:sessionId/runtime-ticket", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = z
    .object({
      clientId: z.string().min(1).max(128),
      snapshot: z.boolean().default(false),
    })
    .safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const sessionId = c.req.param("sessionId");
    if (process.env.SYNAX_DESKTOP_SIDECAR !== "1") {
      return c.json({ transport: "node" as const });
    }
    
    c.header("Cache-Control", "no-store");
    const ticket = await runtimeSessionControl.uiTicket(
      sessionId,
      parsed.data.clientId,
    );
    if (!ticket) throw new Error("Runtime sidecar ticket is unavailable.");
    return c.json({ transport: "rust" as const, ticket });
  } catch (error) {
    return runtimeError(c, error);
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/snapshot", async (c) => {
  const snapshot = await runtimeJournal.snapshotDurable(
    c.req.param("sessionId"),
  );
  return c.json({
    ...snapshot,
    session: projectSessionState(snapshot.session),
    liveChunks: snapshot.liveChunks ?? [],
    completedStepIds: snapshot.completedStepIds ?? [],
  });
});
routes.get("/sessions/:sessionId/stream", async (c) => {
  const sessionId = c.req.param("sessionId");
  try {
    {
      
      await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
    }
  } catch (error) {
    return runtimeError(c, error);
  }
  return streamSSE(c, async (stream) => {
    const observer = new AbortController();
    const detach = () => observer.abort();
    stream.onAbort(detach);
    c.req.raw.signal.addEventListener("abort", detach, { once: true });
    if (c.req.raw.signal.aborted) detach();
    const heartbeat = setInterval(() => {
      if (!observer.signal.aborted)
        void stream
          .writeSSE({ event: SseEventType.Ping, data: String(Date.now()) })
          .catch(detach);
    }, AGENT_RUNTIME_HEARTBEAT_MS);
    
    const auxiliaryWriter = new BoundedEventWriter(event => stream.writeSSE(event), () => {
      detach();
      
      stream.abort();
    });
    
    const unsubscribeCompaction = sessionLiveBus.subscribe(
      sessionId,
      (event) => {
        if (
          observer.signal.aborted ||
          ![
            
            
            "tool_call",
            "context_compaction_started",
            "context_compacted",
            "context_compaction_failed",
            "context_compaction_state",
            "media_job",
            "conversation_git_messages",
            "conversation_git_state",
          ].includes(event.type)
        )
          return;
        auxiliaryWriter.push({ event: event.type, data: JSON.stringify(event) },
          event.type === "context_compaction_state" ? `${event.type}:${event.state.id}`
            : event.type === 'conversation_git_state' && !event.files && !event.changedFileIds?.length && !event.changedFiles?.length
            ? `${event.type}:${event.taskId}` : undefined,
          event.type === 'conversation_git_state' ? event.eventSeq : undefined);
      },
    );
    try {
      if (c.req.query("auxiliary") === "1") {
        if (!observer.signal.aborted)
          await new Promise<void>((resolve) =>
            observer.signal.addEventListener("abort", () => resolve(), {
              once: true,
            }),
          );
        return;
      }
      const snapshot = await runtimeJournal.snapshotDurable(sessionId);
      await stream.writeSSE({
        event: "snapshot",
        id: String(snapshot.cursor),
        data: JSON.stringify(snapshot),
      });
      for await (const record of runtimeJournal.observe(
        sessionId,
        snapshot.cursor,
        observer.signal,
      )) {
        await stream.writeSSE({
          event: "chunk",
          id: String(record.sequence),
          data: JSON.stringify(record),
        });
      }
    } catch (error) {
      if (!observer.signal.aborted) throw error;
    } finally {
      detach();
      unsubscribeCompaction();
      auxiliaryWriter.dispose();
      clearInterval(heartbeat);
      c.req.raw.signal.removeEventListener("abort", detach);
    }
  });
});
routes.get("/sessions/:sessionId/events", async (c) => {
  {
    try {
      const sessionId = c.req.param("sessionId");
      const parsed = listEventsQuerySchema.safeParse(
        Object.fromEntries(new URL(c.req.url).searchParams),
      );
      if (!parsed.success) return validationError(c, parsed.error);
      const items = (await runtimeHistory.listHistoryObjects(
        sessionId,
        "list_events",
      )) as RuntimeEvent[];
      const index = parsed.data.after
        ? items.findIndex((item) => item.id === parsed.data.after)
        : -1;
      return c.json({ items: index >= 0 ? items.slice(index + 1) : items });
    } catch (error) {
      return runtimeError(c, error);
    }
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/plan", async (c) => {
  {
    const plans = await runtimeHistory.listHistoryObjects(
      c.req.param("sessionId"),
      "list_plans",
    );
    return c.json({ plan: plans[0] ?? null });
  }
});

routes.get("/events/stream", (c) => {
  return streamSSE(c, async (stream) => {
    const lifetime = observationLifetime(c.req.raw.signal, stream);
    const onEvent = (event: {
      type: string;
      sessionId: string;
      patch?: Record<string, unknown>;
    }) => {
      if (lifetime.signal.aborted) return;
      
      const current = agentRuntimeStore.tryGetSession(event.sessionId);
      const projected = projectRuntimeSessionEvent(event, current);
      const projectId = current?.projectId;
      const wire = {
        ...(projected
          ? {
              ...event,
              patch: {
                ...event.patch,
                ...projected,
              },
            }
          : event),
        ...(projectId ? { projectId } : {}),
      };
      stream
        .writeSSE({ event: event.type, data: JSON.stringify(wire) })
        .catch(lifetime.stop);
    };
    const unsubscribe = runtimeBus.subscribe(onEvent);
    const heartbeat = setInterval(() => {
      if (!lifetime.signal.aborted)
        void stream
          .writeSSE({ event: SseEventType.Ping, data: String(Date.now()) })
          .catch(lifetime.stop);
    }, 25000);
    try {
      if (lifetime.signal.aborted) return;
      await stream.writeSSE({ event: SseEventType.Connected, data: "{}" });
      await lifetime.ended;
    } finally {
      clearInterval(heartbeat);
      unsubscribe();
      lifetime.dispose();
    }
  });
});

export const streamRoutes = routes;
