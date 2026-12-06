import { logger } from "../../../infrastructure/runtime/logger.js";
import type { AgentSession } from "../contracts.js";
import {
  AUTO_RESUME_CONCURRENCY,
  AUTO_RESUME_MAX_ATTEMPTS,
  AUTO_RESUME_MAX_SESSIONS,
  AUTO_RESUME_START_DELAY_MS,
  autoResumeBackoffMs,
  autoResumeNetworkCooldownMs,
  awaitsGoalDecision,
  goalAwaitsContinuation,
  childTaskSettled,
  clearsAutoResume,
  isNetworkFailure,
  isUserStoppedSession,
  parentStillNeedsChild,
  planSessionResume,
  resumeDecisionForPatch,
  type AutoResumeCause,
  type AutoResumeItem,
  type AutoResumeRecord,
  type AutoResumeSnapshot,
} from "./contracts.js";
import type { AutoResumeJournal } from "./journal.js";

export interface AutoResumeSessionSource {
  list(): AgentSession[];
  get(sessionId: string): AgentSession | undefined;
}

export interface AutoResumeChange {
  sessionId: string;
  removed: boolean;
  phase?: AutoResumeRecord["phase"];
  attempts?: number;
  nextAttemptAt?: string | null;
  online: boolean;
}

export interface SessionAutoResumeOptions {
  journal: AutoResumeJournal;
  sessions: AutoResumeSessionSource;
  
  resume: (sessionId: string, cause: AutoResumeCause) => Promise<void>;
  isOnline: () => boolean;
  
  isEmbedded?: (session: AgentSession) => boolean;
  onChange?: (change: AutoResumeChange) => void;
  now?: () => number;
  startDelayMs?: number;
  
  noteNetworkFailure?: () => void;
  
  beforeScan?: () => Promise<void>;
  
  refreshSession?: (sessionId: string) => Promise<void>;
  concurrency?: number;
  maxAttempts?: number;
  tickIntervalMs?: number;
}


const RETRYABLE_CODES = new Set([
  "SESSION_BUSY",
  "RECOVERY_REQUIRED",
  "ANCESTOR_STOPPING",
  "COMPACTION_BUSY",
  "INTERACTION_PENDING",
  "PROJECTION_RECOVERING",
  "RUNTIME_TRANSPORT_UNAVAILABLE",
  "FORK_PREPARING",
  
  "SUBAGENT_CONTINUE_FAILED",
  "SESSION_LIMIT",
]);

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}










export class SessionAutoResumeService {
  private readonly journal: AutoResumeJournal;
  private readonly sessions: AutoResumeSessionSource;
  private readonly resumeSession: SessionAutoResumeOptions["resume"];
  private readonly isOnline: () => boolean;
  private readonly isEmbedded: (session: AgentSession) => boolean;
  private readonly onChange?: (change: AutoResumeChange) => void;
  private readonly now: () => number;
  private readonly noteNetworkFailure?: () => void;
  private readonly beforeScan?: () => Promise<void>;
  private readonly refreshSession?: (sessionId: string) => Promise<void>;
  private readonly concurrency: number;
  private readonly maxAttempts: number;
  private readonly startDelayMs: number;
  private readonly tickIntervalMs: number;
  private readonly inFlight = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private bootTimer: ReturnType<typeof setTimeout> | undefined;
  private draining: Promise<void> | undefined;
  private stopped = true;

  constructor(options: SessionAutoResumeOptions) {
    this.journal = options.journal;
    this.sessions = options.sessions;
    this.resumeSession = options.resume;
    this.isOnline = options.isOnline;
    this.isEmbedded = options.isEmbedded ?? (() => false);
    this.onChange = options.onChange;
    this.now = options.now ?? Date.now;
    this.noteNetworkFailure = options.noteNetworkFailure;
    this.beforeScan = options.beforeScan;
    this.refreshSession = options.refreshSession;
    this.concurrency = Math.max(1, options.concurrency ?? AUTO_RESUME_CONCURRENCY);
    this.maxAttempts = Math.max(1, options.maxAttempts ?? AUTO_RESUME_MAX_ATTEMPTS);
    this.startDelayMs = Math.max(0, options.startDelayMs ?? AUTO_RESUME_START_DELAY_MS);
    this.tickIntervalMs = Math.max(50, options.tickIntervalMs ?? 1_000);
  }

  



  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.bootTimer = setTimeout(() => {
      this.bootTimer = undefined;
      void this.boot();
    }, this.startDelayMs);
    this.bootTimer.unref?.();
  }

  private async boot(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.journal.load();
      await this.beforeScan?.();
      this.pruneMissingSessions();
      this.collectLeftoverSessions();
      this.report();
    } catch (error) {
      logger.warn({ error }, "[auto-resume] startup scan failed");
    }
    if (this.stopped) return;
    this.timer = setInterval(() => void this.tick(), this.tickIntervalMs);
    this.timer.unref?.();
    await this.tick();
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.bootTimer) clearTimeout(this.bootTimer);
    this.bootTimer = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.draining?.catch(() => {});
    await this.journal.flush();
  }

  get running(): boolean {
    return !this.stopped;
  }

  snapshot(): AutoResumeSnapshot {
    const online = this.isOnline();
    const items: AutoResumeItem[] = this.journal.list().map((record) => ({
      ...record,
      title: this.sessions.get(record.sessionId)?.title ?? null,
    }));
    return { online, items };
  }

  
  dismiss(sessionId: string): boolean {
    this.journal.suppress(sessionId);
    const removed = this.journal.remove(sessionId);
    this.emit({ sessionId, removed: true, online: this.isOnline() });
    return removed;
  }

  



  releaseNetworkWait(): void {
    let released = 0;
    for (const record of this.journal.list()) {
      if (record.phase !== "waiting_network") continue;
      this.update(record.sessionId, {
        phase: "queued",
        nextAttemptAt: null,
        networkWaits: 0,
      });
      released += 1;
    }
    if (released > 0) logger.info({ released }, "[auto-resume] released network wait");
  }

  



  captureActiveSessions(): void {
    for (const session of this.sessions.list()) {
      if (!["running", "queued", "stopping"].includes(session.status)) continue;
      
      if (session.sessionMetadata?.subagentKind === "side-chat") continue;
      if (!this.childStillWanted(session)) continue;
      this.enqueue(session.id, "restart");
    }
    this.report();
  }

  
  private childStillWanted(session: AgentSession): boolean {
    if (!session.parentSessionId) return true;
    
    if (childTaskSettled(session)) return false;
    return parentStillNeedsChild(this.sessions.get(session.parentSessionId), session);
  }

  
  private supervisedChild(session: AgentSession): boolean {
    return Boolean(session.parentSessionId) && session.sessionMetadata?.subagentKind !== "side-chat";
  }

  
  enqueue(sessionId: string, cause: AutoResumeCause, error?: string): void {
    if (this.journal.isSuppressed(sessionId)) return;
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (!this.childStillWanted(session)) return;
    if (session.sessionMetadata?.archivedAt || session.sessionMetadata?.deletedAt) return;
    if (this.isEmbedded(session)) return;
    const existing = this.journal.get(sessionId);
    const at = new Date(this.now()).toISOString();
    if (existing) {
      const record = this.journal.update(sessionId, {
        cause: existing.cause === "network" ? existing.cause : cause,
        
        phase:
          existing.phase === "retrying"
            ? existing.phase
            : existing.phase === "waiting_network"
              ? "waiting_network"
              : this.isOnline()
                ? "queued"
                : "waiting_network",
        updatedAt: at,
        lastError: error ?? existing.lastError,
      });
      if (record) this.emitRecord(record);
      return;
    }
    const record = this.journal.put({
      sessionId,
      projectId: session.projectId,
      cause,
      phase: this.isOnline() ? "queued" : "waiting_network",
      attempts: 0,
      networkWaits: 0,
      enqueuedAt: at,
      updatedAt: at,
      nextAttemptAt: null,
      lastError: error ?? null,
    });
    logger.info({ sessionId, cause }, "[auto-resume] queued session");
    this.emitRecord(record);
  }

  




  handleSessionPatch(
    sessionId: string,
    patch: {
      status?: unknown;
      blockedReason?: unknown;
      stopReason?: unknown;
      sessionMetadata?: unknown;
    },
  ): void {
    if (this.stopped) return;
    const status = typeof patch.status === "string" ? patch.status : undefined;
    if (!status) return;
    const reason =
      typeof patch.blockedReason === "string"
        ? patch.blockedReason
        : typeof patch.stopReason === "string"
          ? patch.stopReason
          : null;

    if (status === "running") {
      
      this.journal.unsuppress(sessionId);
      this.drop(sessionId, "running");
      return;
    }
    const session = this.sessions.get(sessionId);
    const metadata =
      patch.sessionMetadata && typeof patch.sessionMetadata === "object"
        ? (patch.sessionMetadata as Record<string, unknown>)
        : undefined;
    if (
      clearsAutoResume(status, reason) ||
      ((status === "paused" || status === "interrupted") &&
        (Boolean(metadata?.manualStop) ||
          Boolean(session && (isUserStoppedSession(session) || awaitsGoalDecision(session)))))
    ) {
      this.drop(sessionId, status);
      return;
    }
    const cause = resumeDecisionForPatch(status, reason);
    if (!cause) return;
    if (isNetworkFailure(reason)) this.noteNetworkFailure?.();
    this.enqueue(sessionId, cause, typeof reason === "string" ? reason : undefined);
  }

  
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.draining ??= this.drain().finally(() => {
      this.draining = undefined;
    });
    return this.draining;
  }

  private async drain(): Promise<void> {
    const online = this.isOnline();
    const now = this.now();
    const due: AutoResumeRecord[] = [];

    for (const record of this.journal.list()) {
      const session = this.sessions.get(record.sessionId);
      if (!session) {
        this.drop(record.sessionId, "session-missing");
        continue;
      }
      if (!online) {
        if (record.phase !== "waiting_network")
          this.update(record.sessionId, { phase: "waiting_network", nextAttemptAt: null });
        continue;
      }
      const waitUntil = record.nextAttemptAt ? Date.parse(record.nextAttemptAt) : NaN;
      const scheduled = Number.isFinite(waitUntil) && waitUntil > now;
      if (record.phase === "waiting_network") {
        
        if (scheduled) continue;
        this.update(record.sessionId, { phase: "queued", nextAttemptAt: null });
      } else if (scheduled) {
        
        continue;
      }
      due.push(record);
    }

    if (!due.length || !this.isOnline() || this.stopped) return;
    await Promise.all(due.slice(0, this.concurrency).map((record) => this.attempt(record)));
  }

  private async attempt(record: AutoResumeRecord): Promise<void> {
    const { sessionId } = record;
    if (this.inFlight.has(sessionId)) return;
    this.inFlight.add(sessionId);
    let driving = false;
    try {
      
      await this.refreshSession?.(sessionId).catch(() => {});
      const session = this.sessions.get(sessionId);
      if (!session) {
        this.drop(sessionId, "session-missing");
        return;
      }
      if (
        (session.status === "completed" && !goalAwaitsContinuation(session)) ||
        session.status === "cancelled" ||
        session.status === "waiting_permission" ||
        session.status === "waiting_input"
      ) {
        
        this.drop(sessionId, session.status);
        return;
      }
      
      if (isUserStoppedSession(session)) {
        this.drop(sessionId, "user-stop");
        return;
      }
      
      if (awaitsGoalDecision(session)) {
        this.drop(sessionId, "goal-blocked");
        return;
      }
      
      if (session.sessionMetadata?.runtimeControl) {
        this.retryLater(record, "Execution shutdown is still pending.");
        return;
      }
      if (session.activeRunId) {
        this.drop(sessionId, "already-running");
        return;
      }
      
      if (!this.childStillWanted(session)) {
        this.drop(sessionId, "parent-finished");
        return;
      }
      if (this.supervisedChild(session)) {
        
        driving = true;
        this.driveSupervisedChild(record);
        return;
      }
      await this.resumeSession(sessionId, record.cause);
      logger.info(
        { sessionId, cause: record.cause, attempts: record.attempts },
        "[auto-resume] session continued",
      );
      this.drop(sessionId, "resumed");
    } catch (error) {
      this.handleFailure(record, error);
    } finally {
      if (!driving) this.inFlight.delete(sessionId);
    }
  }

  




  private driveSupervisedChild(record: AutoResumeRecord): void {
    void this.resumeSession(record.sessionId, record.cause)
      .then(() => {
        logger.info(
          { sessionId: record.sessionId, cause: record.cause, attempts: record.attempts },
          "[auto-resume] subagent continued",
        );
        this.drop(record.sessionId, "resumed");
      })
      .catch((error) => this.handleFailure(record, error))
      .finally(() => this.inFlight.delete(record.sessionId));
  }

  private handleFailure(record: AutoResumeRecord, error: unknown): void {
    const message = errorMessage(error);
    const code = errorCode(error);
    const sessionId = record.sessionId;

    if (isNetworkFailure(message) || isNetworkFailure(code)) {
      this.noteNetworkFailure?.();
      
      const networkWaits = record.networkWaits + 1;
      this.update(sessionId, {
        phase: "waiting_network",
        networkWaits,
        nextAttemptAt: new Date(
          this.now() + autoResumeNetworkCooldownMs(networkWaits),
        ).toISOString(),
        lastError: message,
      });
      logger.warn({ sessionId, code }, "[auto-resume] waiting for connectivity");
      return;
    }
    if (code && !RETRYABLE_CODES.has(code)) {
      logger.warn(
        { sessionId, code, message },
        "[auto-resume] session cannot be continued automatically",
      );
      this.drop(sessionId, `unrecoverable:${code}`);
      return;
    }
    this.retryLater(record, message);
  }

  private retryLater(record: AutoResumeRecord, message: string): void {
    const attempts = record.attempts + 1;
    if (attempts >= this.maxAttempts) {
      logger.warn(
        { sessionId: record.sessionId, attempts, message },
        "[auto-resume] giving up after repeated failures",
      );
      this.drop(record.sessionId, "attempts-exhausted");
      return;
    }
    const nextAttemptAt = new Date(this.now() + autoResumeBackoffMs(attempts)).toISOString();
    this.update(record.sessionId, {
      phase: "retrying",
      attempts,
      nextAttemptAt,
      lastError: message,
    });
  }

  
  private collectLeftoverSessions(): void {
    const now = this.now();
    const candidates = this.sessions
      .list()
      .slice()
      
      .sort(
        (a, b) =>
          Number(Boolean(a.parentSessionId)) - Number(Boolean(b.parentSessionId)) ||
          b.updatedAt.localeCompare(a.updatedAt),
      );
    let queued = 0;
    for (const session of candidates) {
      if (queued >= AUTO_RESUME_MAX_SESSIONS) break;
      if (this.isEmbedded(session)) continue;
      if (this.journal.get(session.id)) {
        queued += 1;
        continue;
      }
      const decision = planSessionResume(session, {
        now,
        parent: session.parentSessionId
          ? this.sessions.get(session.parentSessionId)
          : undefined,
      });
      if (!decision.resume) continue;
      this.enqueue(session.id, decision.cause);
      queued += 1;
    }
  }

  private pruneMissingSessions(): void {
    for (const record of this.journal.list()) {
      if (this.sessions.get(record.sessionId)) continue;
      this.journal.remove(record.sessionId);
    }
  }

  private update(sessionId: string, patch: Partial<AutoResumeRecord>): void {
    const record = this.journal.update(sessionId, {
      ...patch,
      updatedAt: new Date(this.now()).toISOString(),
    });
    if (record) this.emitRecord(record);
  }

  private drop(sessionId: string, reason: string): void {
    if (!this.journal.remove(sessionId)) return;
    logger.info({ sessionId, reason }, "[auto-resume] removed from queue");
    this.emit({ sessionId, removed: true, online: this.isOnline() });
  }

  private report(): void {
    for (const record of this.journal.list()) this.emitRecord(record);
  }

  private emitRecord(record: AutoResumeRecord): void {
    this.emit({
      sessionId: record.sessionId,
      removed: false,
      phase: record.phase,
      attempts: record.attempts,
      nextAttemptAt: record.nextAttemptAt,
      online: this.isOnline(),
    });
  }

  private emit(change: AutoResumeChange): void {
    try {
      this.onChange?.(change);
    } catch (error) {
      logger.warn({ error }, "[auto-resume] change listener failed");
    }
  }
}
