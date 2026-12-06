
















export interface HistoryEntity {
  kind: string;
  value: unknown;
}


const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "blocked",
]);








export function mustCommitSynchronously(entity: HistoryEntity): boolean {
  const value = entity.value as { role?: unknown; status?: unknown } | null;
  if (entity.kind === "runtime.message") return !value || value.role === "user";
  if (entity.kind === "runtime.tool_call") return true;
  if (entity.kind === "runtime.run")
    return typeof value?.status === "string" && TERMINAL_RUN_STATUSES.has(value.status);
  return false;
}


export function canDeferCommit(entity: HistoryEntity): boolean {
  return !mustCommitSynchronously(entity);
}

export interface HistoryCommitSchedule {
  setTimeout(handler: () => void, millis: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface HistoryCommitBatcherOptions {
  
  windowMs?: number;
  
  maxObjects?: number;
  maxBytes?: number;
  
  maxAttempts?: number;
  
  schedule?: HistoryCommitSchedule;
  
  onError?(sessionId: string, error: unknown): void;
  



  onAbandon?(degradation: HistoryCommitDegradation): void;
}


const MAX_DEGRADED_IDS = 64;





export interface HistoryCommitDegradation {
  sessionId: string;
  
  lostEntities: number;
  
  entityIds: string[];
  lastError: string;
  since: string;
}


export class HistoryCommitAbandonedError extends Error {
  readonly code = "HISTORY_PERSISTENCE_DEGRADED";
  constructor(readonly degradation: HistoryCommitDegradation) {
    super(
      `history persistence degraded for session ${degradation.sessionId}: ` +
        `${degradation.lostEntities} entities were not committed (${degradation.lastError})`,
    );
    this.name = "HistoryCommitAbandonedError";
  }
}

function entityId(entity: HistoryEntity): string | undefined {
  const id = (entity.value as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : undefined;
}

export interface HistoryCommitStats {
  commits: number;
  objects: number;
}

interface Waiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}


interface PendingCommit {
  ifAbsent: boolean;
  objects: HistoryEntity[];
  bytes: number;
  waiters: Waiter[];
  
  attempts: number;
}

interface SessionCommits {
  pending: PendingCommit[];
  timer: unknown;
  draining: Promise<void> | undefined;
}

const DEFAULT_WINDOW_MS = 25;
const DEFAULT_MAX_OBJECTS = 256;
const DEFAULT_MAX_BYTES = 768 * 1024;
const DEFAULT_MAX_ATTEMPTS = 3;

const FRAME_ENVELOPE_BYTES = 16;

const nodeSchedule: HistoryCommitSchedule = {
  setTimeout: (handler, millis) => setTimeout(handler, millis),
  clearTimeout: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
};








export class HistoryCommitBatcher {
  private readonly sessions = new Map<string, SessionCommits>();
  private readonly windowMs: number;
  private readonly maxObjects: number;
  private readonly maxBytes: number;
  private readonly maxAttempts: number;
  private readonly schedule: HistoryCommitSchedule;
  private readonly onError: (sessionId: string, error: unknown) => void;
  private readonly onAbandon: (degradation: HistoryCommitDegradation) => void;
  
  private readonly degraded = new Map<string, HistoryCommitDegradation>();
  private commits = 0;
  private objects = 0;

  constructor(
    private readonly commit: (
      sessionId: string,
      objects: HistoryEntity[],
      ifAbsent: boolean,
    ) => Promise<void>,
    options: HistoryCommitBatcherOptions = {},
  ) {
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxObjects = Math.max(1, options.maxObjects ?? DEFAULT_MAX_OBJECTS);
    this.maxBytes = Math.max(FRAME_ENVELOPE_BYTES, options.maxBytes ?? DEFAULT_MAX_BYTES);
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.schedule = options.schedule ?? nodeSchedule;
    this.onError = options.onError ?? (() => {});
    this.onAbandon = options.onAbandon ?? (() => {});
  }

  






  enqueue(
    sessionId: string,
    entities: HistoryEntity[],
    ifAbsent = false,
  ): Promise<void> {
    if (!entities.length) return Promise.resolve();
    const session = this.session(sessionId);
    const touched: PendingCommit[] = [];
    let current: PendingCommit | undefined;
    for (const entity of entities) {
      const bytes = Buffer.byteLength(JSON.stringify(entity)) + 1;
      if (
        !current ||
        current.ifAbsent !== ifAbsent ||
        current.objects.length >= this.maxObjects ||
        current.bytes + bytes > this.maxBytes
      ) {
        current = {
          ifAbsent,
          objects: [],
          bytes: FRAME_ENVELOPE_BYTES,
          waiters: [],
          attempts: 0,
        };
        session.pending.push(current);
        touched.push(current);
      }
      current.objects.push(entity);
      current.bytes += bytes;
    }
    
    const settled = new Promise<void>((resolve, reject) => {
      let outstanding = touched.length;
      let failed = false;
      const done = () => {
        if (--outstanding === 0 && !failed) resolve();
      };
      const fail = (error: unknown) => {
        if (failed) return;
        failed = true;
        reject(error);
      };
      for (const pending of touched) pending.waiters.push({ resolve: done, reject: fail });
    });
    
    if (
      current &&
      (current.objects.length >= this.maxObjects ||
        current.bytes > this.maxBytes)
    )
      void this.flushNow(sessionId);
    else this.arm(sessionId, session);
    return settled;
  }

  
  async flush(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.disarm(session);
    if (session.draining) await session.draining;
    if (!session.pending.length) {
      this.sweep(sessionId, session);
      return;
    }
    await this.drain(sessionId, session);
  }

  async flushAll(): Promise<void> {
    for (const sessionId of [...this.sessions.keys()]) await this.flush(sessionId);
  }

  




  hasPending(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    return (
      session.pending.length > 0 ||
      session.draining !== undefined ||
      session.timer !== undefined
    );
  }

  
  pendingObjects(sessionId: string): number {
    return (this.sessions.get(sessionId)?.pending ?? []).reduce(
      (total, pending) => total + pending.objects.length,
      0,
    );
  }

  
  degradation(sessionId: string): HistoryCommitDegradation | undefined {
    const degradation = this.degraded.get(sessionId);
    return degradation ? { ...degradation, entityIds: [...degradation.entityIds] } : undefined;
  }

  
  acknowledgeDegradation(sessionId: string): void {
    this.degraded.delete(sessionId);
  }

  
  stats(): HistoryCommitStats {
    return { commits: this.commits, objects: this.objects };
  }

  private session(sessionId: string): SessionCommits {
    let session = this.sessions.get(sessionId);
    if (!session) {
      session = { pending: [], timer: undefined, draining: undefined };
      this.sessions.set(sessionId, session);
    }
    return session;
  }

  private arm(sessionId: string, session: SessionCommits): void {
    if (session.timer !== undefined) return;
    session.timer = this.schedule.setTimeout(() => {
      session.timer = undefined;
      void this.flushNow(sessionId);
    }, this.windowMs);
  }

  private disarm(session: SessionCommits): void {
    if (session.timer === undefined) return;
    this.schedule.clearTimeout(session.timer);
    session.timer = undefined;
  }

  
  private flushNow(sessionId: string): Promise<void> {
    return this.flush(sessionId).catch((error) => this.onError(sessionId, error));
  }

  private drain(sessionId: string, session: SessionCommits): Promise<void> {
    if (session.draining) return session.draining;
    const running = this.drainPending(sessionId, session);
    session.draining = running;
    const settled = () => {
      if (session.draining === running) session.draining = undefined;
      this.sweep(sessionId, session);
    };
    void running.then(settled, settled);
    return running;
  }

  






  private takeBatch(session: SessionCommits): PendingCommit {
    const head = session.pending.shift()!;
    const batch: PendingCommit = {
      ifAbsent: head.ifAbsent,
      objects: [...head.objects],
      bytes: head.bytes,
      waiters: [...head.waiters],
      attempts: head.attempts,
    };
    while (session.pending.length) {
      const next = session.pending[0];
      if (next.ifAbsent !== batch.ifAbsent) break;
      const mergedBytes = batch.bytes + next.bytes - FRAME_ENVELOPE_BYTES;
      if (
        batch.objects.length + next.objects.length > this.maxObjects ||
        mergedBytes > this.maxBytes
      )
        break;
      session.pending.shift();
      batch.objects.push(...next.objects);
      batch.bytes = mergedBytes;
      batch.waiters.push(...next.waiters);
      batch.attempts = Math.max(batch.attempts, next.attempts);
    }
    return batch;
  }

  private async drainPending(
    sessionId: string,
    session: SessionCommits,
  ): Promise<void> {
    while (session.pending.length) {
      const pending = this.takeBatch(session);
      try {
        await this.commit(sessionId, pending.objects, pending.ifAbsent);
      } catch (error) {
        
        pending.attempts += 1;
        if (pending.attempts < this.maxAttempts) {
          session.pending.unshift(pending);
          this.arm(sessionId, session);
        } else this.abandon(sessionId, pending, error);
        for (const waiter of pending.waiters) waiter.reject(error);
        throw error;
      }
      this.commits += 1;
      this.objects += pending.objects.length;
      for (const waiter of pending.waiters) waiter.resolve();
    }
  }

  
  private abandon(sessionId: string, pending: PendingCommit, error: unknown): void {
    const current = this.degraded.get(sessionId);
    const degradation: HistoryCommitDegradation = current ?? {
      sessionId,
      lostEntities: 0,
      entityIds: [],
      lastError: "",
      since: new Date().toISOString(),
    };
    degradation.lostEntities += pending.objects.length;
    for (const entity of pending.objects) {
      if (degradation.entityIds.length >= MAX_DEGRADED_IDS) break;
      const id = entityId(entity);
      if (id) degradation.entityIds.push(id);
    }
    degradation.lastError = error instanceof Error ? error.message : String(error);
    this.degraded.set(sessionId, degradation);
    try {
      this.onAbandon(this.degradation(sessionId)!);
    } catch {
      
    }
  }

  private sweep(sessionId: string, session: SessionCommits): void {
    if (
      session.timer !== undefined ||
      session.draining ||
      session.pending.length
    )
      return;
    if (this.sessions.get(sessionId) === session) this.sessions.delete(sessionId);
  }
}
