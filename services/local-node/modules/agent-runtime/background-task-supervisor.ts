import { createHash } from "node:crypto";
import { terminalManager } from "../../infrastructure/terminals/terminal-manager.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import {
  taskWatchOf,
  watchCanWake,
  type BackgroundTaskWatch,
} from "./background-task-watch.js";
import { runCoordinator } from "./run-coordinator.js";
import { AgentRuntimeError } from "./runtime-errors.js";
import { runtimeBus } from "./runtime-bus.js";
import { agentRuntimeStore as store } from "./session-store.js";
import { withSessionWorkspaceLock } from "./session-workspace-lock.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";

export async function updateTaskWatch(
  sessionId: string,
  runId: string,
  action: "pause" | "resume" | "cancel",
) {
  await withSessionWorkspaceLock(sessionId, async () => {
    await store.hydrateSessionSummary(sessionId, true);
    const session = store.getSession(sessionId);
    const watch = taskWatchOf(session);
    if (watch?.runId !== runId) return;
    
    
    const next =
      action === "cancel"
        ? session.activeRunId === runId
          ? { ...watch, cancelled: true }
          : null
        : { ...watch, paused: action === "pause" };
    store.updateSessionMetadata(sessionId, { backgroundTaskWatch: next });
    await store.flushSession(sessionId);
  });
}

async function terminalResult(projectId: string, watch: BackgroundTaskWatch) {
  try {
    const terminal = await terminalManager.getAuthoritative(
      watch.processId,
      projectId,
    );
    if (
      terminal.ownerSessionId !== watch.sessionId ||
      terminal.kind !== "service"
    )
      return "Result unavailable.";
    if (terminal.state === "unconfirmed")
      return "The host lost contact with the process. Its outcome is unknown.";
    if (terminal.state !== "closed") return null;
    return terminal.exitCode == null
      ? "Stopped without a confirmed exit code."
      : `Exited with code ${terminal.exitCode}.`;
  } catch (error) {
    if (
      error instanceof AgentRuntimeError &&
      error.code === "TERMINAL_ERROR" &&
      error.status === 404
    )
      return "The terminal record is missing. Its outcome is unknown.";
    throw error;
  }
}


export class BackgroundTaskSupervisor {
  private readonly watched = new Set<string>();
  private readonly pending = new Map<string, Promise<void>>();
  private timer?: ReturnType<typeof setInterval>;
  private unsubscribe?: () => void;
  private scan?: Promise<void>;
  private indexed = false;

  start() {
    if (this.timer) return;
    this.unsubscribe = runtimeBus.subscribe((event) => {
      const { sessionId } = event;
      if (
        event.type === "session_deleted" ||
        event.type === "session_archived"
      ) {
        this.watched.delete(sessionId);
        return;
      }
      if (
        event.type === "session_changed" &&
        typeof event.patch?.sessionMetadata === "object" &&
        event.patch.sessionMetadata !== null &&
        "backgroundTaskWatch" in (event.patch.sessionMetadata as object)
      ) {
        this.watched.add(sessionId);
        void this.check(sessionId);
      }
      if (
        this.watched.has(sessionId) &&
        (event.type === "session_process_changed" ||
          (event.type === "session_changed" && event.patch?.status))
      )
        void this.check(sessionId);
    });
    const tick = () => {
      if (!this.indexed && !this.scan) {
        this.scan = store
          .hydrateSessions()
          .then(() => {
            for (const session of store.listSessions({ limit: Infinity }))
              if (taskWatchOf(session)) this.watched.add(session.id);
            this.indexed = true;
            if (this.timer) for (const id of this.watched) void this.check(id);
          })
          .catch((error) =>
            logger.warn({ error }, "Could not restore background task watches"),
          )
          .finally(() => {
            this.scan = undefined;
          });
      }
      for (const id of this.watched) void this.check(id);
    };
    this.timer = setInterval(tick, 15_000);
    this.timer.unref();
    tick();
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.unsubscribe?.();
    await this.scan;
    await Promise.all(this.pending.values());
    this.watched.clear();
    this.indexed = false;
  }

  private check(id: string) {
    const existing = this.pending.get(id);
    if (existing) return existing;
    const task = this.reconcile(id)
      .catch((error) =>
        logger.warn(
          { sessionId: id, error },
          "Background task watch will retry",
        ),
      )
      .finally(() => this.pending.delete(id));
    this.pending.set(id, task);
    return task;
  }

  private async reconcile(sessionId: string) {
    await store.flushSession(sessionId, { preserveFailure: true });
    const { session, run, queuedInputs } =
      await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
    const watch = taskWatchOf(session);
    if (!watch) {
      const local = store.tryGetSession(sessionId);
      if (!local || !taskWatchOf(local)) this.watched.delete(sessionId);
      return;
    }
    if (
      (run && run.id !== watch.runId) ||
      (!session.activeRunId &&
        (watch.cancelled || session.sessionMetadata?.manualStop))
    ) {
      await updateTaskWatch(sessionId, watch.runId, "cancel");
      return;
    }
    if (!watchCanWake(session, run, watch) || queuedInputs?.length) return;
    const result = await terminalResult(session.projectId, watch);
    if (!result || !this.timer) return;
    const message = [
      `Background process ${watch.processId}: ${result}`,
      `Requested follow-up: ${watch.nextStep}`,
      "Use the original conversation and current permissions. Check the observed outcome before acting. If uncertain, report it; do not assume success or relaunch the process.",
    ].join("\n");
    const key = createHash("sha256")
      .update(JSON.stringify([sessionId, watch.runId, watch.processId]))
      .digest("hex");
    await runCoordinator.submitAsync(
      sessionId,
      {
        message,
        messageSource: "system_injection",
        model: run?.model ?? undefined,
      },
      `task-watch:${key}`,
      "continue",
      { unattended: true, watchRunId: watch.runId },
    );
    await updateTaskWatch(sessionId, watch.runId, "cancel");
  }
}

export const backgroundTaskSupervisor = new BackgroundTaskSupervisor();
