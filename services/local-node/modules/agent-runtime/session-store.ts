import { createHash } from "node:crypto";
import type { ContextCompactionState } from "./context-compaction-state.js";
import type { ContextComposition } from "./context-composition.js";
import type {
  AgentContextBundle,
  AgentRun,
  AgentRunPart,
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
  CompactionRecord,
  EvidenceArtifact,
  PermissionDecision,
  RuntimeEvent,
  ThinkingSummary,
  ToolCallRecord,
} from "./contracts.js";
import { emitRuntimeBusEvent } from "./runtime-bus-bridge.js";
import { AgentNotFoundError } from "./runtime-errors.js";
import { nowIso } from "./runtime-ids.js";
import { sessionLiveBus } from "./session-live-bus.js";
import { hydrateHistoryValues, readHistoryList, sessionPages } from './sidecar/history-pages.js';
import { projectSessionState } from "./session-projection.js";
import {
  compareSessionsForList,
  compareSessionsForPage,
} from "./session-order.js";
import {
  decode,
  markAuxiliaryUsageActivity,
  patchRuntime,
  persistEntity,
  persistWorkChange,
  runtimeClient,
  seedSession,
} from "./sidecar/runtime-repository.js";
import { RuntimeSidecarError } from "./sidecar/sidecar-client.js";
import {
  projectSessionUsage,
  type SessionUsageProjection,
} from "./usage-projection.js";
import {
  isUserInputMessage,
  readSessionAnalytics,
  usesFlowHistoryAnalytics,
  withCompletedRunAnalytics,
  withStepAnalytics,
  withToolCallAnalytics,
  withUserInputAnalytics,
  type SessionAnalytics,
} from "./analytics-projection.js";
import type { WorkRecord } from "./work-store.js";
import {
  accumulateWaitWindow,
  isAwaitingUser,
  isParkedStep,
  type WaitWindow,
} from "./step-execution-time.js";
import { logger } from "../../infrastructure/runtime/logger.js";

type Entity = { id: string; sessionId?: string | null };
export type SessionRetirementReason = "archived" | "deleted";
export interface SessionRetirement {
  session: AgentSession;
  reason: SessionRetirementReason;
}
type SessionRetirementListener = (event: SessionRetirement) => void;
const retirementListeners = new Set<SessionRetirementListener>();






export function onSessionRetired(
  listener: SessionRetirementListener,
): () => void {
  retirementListeners.add(listener);
  return () => {
    retirementListeners.delete(listener);
  };
}
function notifySessionRetired(event: SessionRetirement): void {
  for (const listener of [...retirementListeners]) {
    try {
      listener({ session: copy(event.session), reason: event.reason });
    } catch (error) {
      
      logger.warn(
        { error, sessionId: event.session.id, reason: event.reason },
        "[agent-runtime] session retirement listener failed",
      );
    }
  }
}
export interface SessionArchiveBatch {
  archiveBatchId: string;
  rootSessionId: string;
  title: string | null;
  prompt: string;
  projectId: string;
  archivedAt: string;
  sessionCount: number;
}
export interface SessionArchiveResult {
  archiveBatchId: string;
  archivedAt: string;
  archivedSessionIds: string[];
}
const collections = {
  message: "list_messages",
  run: "list_runs",
  step: "list_steps",
  part: "list_parts",
  tool_call: "list_tool_calls",
  event: "list_events",
  artifact: "list_artifacts",
  context: "list_contexts",
  work: "list_work",
  plan: "list_plans",
  aux_usage: "list_aux_usage",
  thinking: "list_thinking",
  compaction: "list_compactions",
  permission: "list_permissions",
  interaction: "list_interactions",
} as const;
const copy = <T,>(value: T): T => structuredClone(value);








const WORKING_SET_LIMIT = Math.max(
  1,
  Number(process.env.SYNAX_RUNTIME_WORKING_SET ?? 12),
);
const EVICTABLE_SESSION_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);



async function readAll<T extends readonly unknown[]>(reads: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  const results = await Promise.allSettled(reads);
  const failure = results.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
  return results.map(result => (result as PromiseFulfilledResult<unknown>).value) as unknown as T;
}








function isIndexedSession(value: unknown): value is AgentSession {
  const session = value as Partial<AgentSession> | null | undefined;
  return typeof session?.id === 'string' && session.id.length > 0
    && typeof session.projectId === 'string'
    && typeof session.createdAt === 'string'
    && typeof session.updatedAt === 'string';
}



export class AgentRuntimeStore {
  private sessions = new Map<string, AgentSession>();
  private deletedSessions = new Set<string>();
  private entities = new Map<string, Map<string, Entity>>();
  private tails = new Map<string, Promise<void>>();
  private failures = new Map<string, unknown>();
  private loaded = new Set<string>();
  private historyCursors = new Map<string, { revision: number; generation: number }>();
  private executionBoundaries = new Map<string, number>();
  private messageSequences = new Map<string, number>();
  
  private loadedAt = new Map<string, number>();
  private loading = new Map<string, Promise<void>>();
  private listing?: Promise<void>;
  private staged?: { writes: Array<() => void>; undo: Array<() => void> };
  




  private readonly summaryLeases = new Map<
    string,
    { at: number; task: Promise<void> }
  >();
  private static readonly SUMMARY_LEASE_MS = 250;
  transaction<T>(action: () => T): T {
    const outer = !this.staged;
    const batch = (this.staged ??= { writes: [], undo: [] });
    const writes = batch.writes.length,
      undo = batch.undo.length;
    try {
      const result = action();
      if (outer) {
        this.staged = undefined;
        for (const commit of batch.writes) commit();
      }
      return result;
    } catch (error) {
      for (const revert of batch.undo.splice(undo).reverse()) revert();
      batch.writes.length = writes;
      if (outer) this.staged = undefined;
      throw error;
    }
  }
  private set<K, V>(map: Map<K, V>, key: K, value: V): void {
    const existed = map.has(key),
      before = map.get(key);
    this.staged?.undo.push(() => {
      if (existed) map.set(key, before!);
      else map.delete(key);
    });
    map.set(key, value);
  }

  private queue(sessionId: string, action: () => Promise<void>): void {
    this.summaryLeases.delete(sessionId);
    if (this.staged) {
      this.staged.writes.push(() => this.queue(sessionId, action));
      return;
    }
    const write = (this.tails.get(sessionId) ?? Promise.resolve()).then(
      async () => {
        await action();
      },
    );
    const settled = write.catch((error) => {
      this.failures.set(sessionId, error);
    });
    this.tails.set(sessionId, settled);
  }
  







  async flushSession(
    sessionId: string,
    options: { preserveFailure?: boolean } = {},
  ): Promise<void> {
    let tail: Promise<void> | undefined;
    do {
      tail = this.tails.get(sessionId);
      await tail;
    } while (tail !== this.tails.get(sessionId));
    const failure = this.failures.get(sessionId);
    if (failure && options.preserveFailure) throw failure;
    this.tails.delete(sessionId);
    if (failure) {
      this.failures.delete(sessionId);
      throw failure;
    }
  }
  async flush(): Promise<void> {
    
    const results = await Promise.allSettled(
      [...new Set([...this.tails.keys(), ...this.failures.keys()])].map((id) => this.flushSession(id)),
    );
    const failed = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed.length === 1) throw failed[0].reason;
    if (failed.length > 1)
      throw new AggregateError(failed.map((result) => result.reason), `${failed.length} session writes failed`);
  }
  enqueueAssetBinding(sessionId: string, assetId: string): void {
    this.queue(sessionId, async () => {
      await runtimeClient().historyCommandGlobal({ sessionId: "assets", requestId: `asset-bind:${sessionId}:${assetId}`,
        operation: "asset_bind", payload: { sessionId, assetId } });
    });
  }
  enqueueControl(sessionId: string, requestId: string, operation: string, payload: unknown): void {
    const input = copy(payload);
    this.queue(sessionId, async () => {
      const result = await patchRuntime(sessionId, operation, input, requestId);
      if (result.entity) {
        const kind = operation.startsWith('permission_') ? 'permission' : 'interaction';
        const record = result.entity as Entity;
        this.collection(kind).set(record.id, copy(record));
        
        await runtimeClient().historyCommand({ sessionId, requestId: `control-history:${createHash('sha256').update(requestId).digest('hex')}`,
          operation: 'reconcile_stream', payload: {} }).catch(error => {
          if (!(error instanceof RuntimeSidecarError) || error.code !== 'REQUEST_CONFLICT') throw error;
        });
      }
    });
  }
  async hydrateSessions(signal?: AbortSignal): Promise<void> {
    if (this.listing) return this.listing;
    const previous = new Map(this.sessions);
    this.listing = (async () => {
      for await (const items of sessionPages<AgentSession>(runtimeClient(), signal)) {
        for (const session of items) {
          if (!isIndexedSession(session) || this.deletedSessions.has(session.id)) continue;
          
          if (this.sessions.get(session.id) === previous.get(session.id)) this.sessions.set(session.id, copy(session));
        }
      }
    })().finally(() => { this.listing = undefined; });
    return this.listing;
  }
  async hydrateSession(
    sessionId: string,
    refresh = false,
    options: { include?: readonly (keyof typeof collections)[]; execution?: boolean } = {},
  ): Promise<void> {
    if (this.deletedSessions.has(sessionId)) throw new AgentNotFoundError(sessionId);
    this.summaryLeases.delete(sessionId);
    const kinds = options.include?.length
      ? [...new Set(options.include)].filter(kind => kind in collections)
      : null;
    if (this.loaded.has(sessionId) && !refresh && (options.execution || !this.executionBoundaries.has(sessionId))) {
      await this.flushSession(sessionId);
      return;
    }
    const existing = this.loading.get(sessionId);
    if (existing) return existing;
    const load = (async () => {
      await this.flushSession(sessionId);
      const head = decode<{ revision: number; generation: number; messageSequence?: number; checkpoint?: { throughRevision: number } }>(await runtimeClient().historyCommandGlobal({
        sessionId, requestId: `working-head:${sessionId}:${Date.now()}`, operation: "context_current", payload: {},
      }));
      const boundary = options.execution ? head.checkpoint?.throughRevision : undefined;
      const previousCursor = this.historyCursors.get(sessionId);
      if (!kinds && this.loaded.has(sessionId) && this.executionBoundaries.get(sessionId) === boundary && previousCursor?.generation === head.generation && previousCursor.revision <= head.revision) {
        await this.refreshSessionChanges(sessionId, previousCursor.revision, head);
        this.touchLoaded(sessionId);
        return;
      }
      await runtimeClient().historyCommand({ sessionId, requestId: `hydrate-history:${sessionId}:${Date.now()}`,
        operation: 'reconcile_stream', payload: {} });
      const previousSession = this.sessions.get(sessionId);
      const loadingKinds = kinds ?? (Object.keys(collections) as (keyof typeof collections)[]);
      const previous = new Map(loadingKinds.map(kind => [kind,
        new Map([...this.collection(kind)].filter(([, record]) => record.sessionId === sessionId)),
      ]));
      const [snapshotBytes, entries, control] = await readAll([
        runtimeClient().uiSnapshot(sessionId),
        readAll(loadingKinds.map(async kind => [kind, boundary === undefined
          ? await readHistoryList<Entity>(runtimeClient(), sessionId, collections[kind])
          : await this.readExecutionEntities(sessionId, kind, boundary, head)] as const)),
        patchRuntime(sessionId, "read", {}),
      ]);
      const snapshot = decode<{ session: AgentSession; run: AgentRun | null }>(snapshotBytes);
      const incoming = new Map(entries.map(([kind, records]) => [kind, new Map(records.map(record => [record.id, record]))]));
      if (boundary !== undefined) {
        const refs: Array<{ kind: string; id: string }> = [];
        if (snapshot.session.contextSnapshotId) refs.push({ kind: "context", id: snapshot.session.contextSnapshotId });
        const loadedSkills = snapshot.session.sessionMetadata?.loadedSkillContexts;
        if (loadedSkills && typeof loadedSkills === "object")
          for (const id of Object.values(loadedSkills)) if (typeof id === "string") refs.push({ kind: "context", id });
        const activeWorkId = snapshot.session.sessionMetadata?.activeWorkId;
        if (typeof activeWorkId === "string") refs.push({ kind: "work", id: activeWorkId });
        const plan = snapshot.session.sessionMetadata?.plan as { id?: string } | undefined;
        if (plan?.id) refs.push({ kind: "plan", id: plan.id });
        await this.readExecutionRefs(sessionId, refs, incoming, true);
        const work = typeof activeWorkId === "string" ? incoming.get("work")?.get(activeWorkId) as WorkRecord | undefined : undefined;
        const evidence = new Map<string, { kind: string; id: string }>();
        for (const entry of work?.evidence ?? []) {
          for (const id of entry.toolCallIds ?? []) evidence.set(`tool:${id}`, { kind: "tool", id });
          for (const id of entry.artifactIds ?? []) evidence.set(`artifact:${id}`, { kind: "artifact", id });
        }
        for (const record of work?.verifications ?? []) evidence.set(`tool:${record.toolCallId}`, { kind: "tool", id: record.toolCallId });
        const all = [...evidence.values()];
        for (let offset = 0; offset < all.length; offset += 128) await this.readExecutionRefs(sessionId, all.slice(offset, offset + 128), incoming);
      }
      if (snapshot.run) incoming.get("run")?.set(snapshot.run.id, snapshot.run);
      for (const permission of control.permissions as PermissionDecision[]) incoming.get("permission")?.set(permission.id, permission);
      for (const interaction of control.interactions as Entity[]) incoming.get("interaction")?.set(interaction.id, interaction);
      await (await import("./media-assets.js")).hydrateSessionAssets(sessionId);
      if (this.deletedSessions.has(sessionId)) throw new AgentNotFoundError(sessionId);
      
      if (this.sessions.get(sessionId) === previousSession && isIndexedSession(snapshot.session)) this.sessions.set(sessionId, snapshot.session);
      for (const [kind, records] of incoming) {
        const map = this.collection(kind);
        const before = previous.get(kind)!;
        for (const [id, old] of before) {
          if (!map.has(id)) records.delete(id);
          else if (map.get(id) !== old) records.set(id, map.get(id)!);
        }
        for (const [id, value] of map) {
          if (value.sessionId === sessionId && !before.has(id)) records.set(id, value);
        }
        for (const [id, value] of map) if (value.sessionId === sessionId) map.delete(id);
        for (const [id, value] of records) map.set(id, value);
        if (kind === "message") {
          let sequence = head.messageSequence ?? 0;
          for (const value of records.values()) sequence = Math.max(sequence, Number((value as { sequence?: number }).sequence) || 0);
          this.messageSequences.set(sessionId, sequence);
        }
      }
      if (!kinds) {
        this.historyCursors.set(sessionId, head);
        if (boundary === undefined) this.executionBoundaries.delete(sessionId); else this.executionBoundaries.set(sessionId, boundary);
        this.loaded.add(sessionId);
        this.touchLoaded(sessionId);
        this.evictWorkingSet(sessionId);
      }
    })();
    this.loading.set(sessionId, load);
    try {
      await load;
    } finally {
      this.loading.delete(sessionId);
    }
  }
  
  hasExecutionBoundary(sessionId: string): boolean {
    return this.executionBoundaries.has(sessionId);
  }
  private touchLoaded(sessionId: string): void {
    this.loadedAt.delete(sessionId);
    this.loadedAt.set(sessionId, Date.now());
  }
  async hydrateExecutionSession(sessionId: string, refresh = false): Promise<void> {
    return this.hydrateSession(sessionId, refresh, { execution: true });
  }
  

  async hydrateSessionFamily(sessionId: string): Promise<void> {
    const ancestors = new Set<string>();
    let rootId = sessionId;
    for (;;) {
      if (ancestors.has(rootId)) throw new Error("Session ancestry contains a cycle.");
      ancestors.add(rootId);
      await this.hydrateSessionSummary(rootId);
      const parent = this.getSession(rootId).parentSessionId;
      if (!parent) break;
      rootId = parent;
    }
    const pending = [rootId];
    const seen = new Set(pending);
    for (let offset = 0; offset < pending.length;) {
      const batch = pending.slice(offset, offset + 4);
      offset += batch.length;
      await readAll(batch.map(id => this.hydrateSessionSummary(id)));
      for (const id of batch) for (const child of this.getSession(id).childSessionIds ?? []) {
        if (seen.has(child)) continue;
        seen.add(child); pending.push(child);
      }
    }
  }
  private async readExecutionEntities(sessionId: string, kind: string, fromRevision: number, head: { revision: number; generation: number }): Promise<Entity[]> {
    const collection = kind === "tool_call" ? "tool" : kind === "aux_usage" ? "aux" : kind;
    let cursor: unknown = null;
    const items: Entity[] = [];
    do {
      const page = decode<{ items: Entity[]; cursor: unknown }>(await runtimeClient().historyCommandGlobal({
        sessionId, requestId: `working-tail:${sessionId}:${kind}:${Date.now()}`, operation: "execution_entities",
        payload: { collection, fromRevision, throughRevision: head.revision, generation: head.generation, cursor },
      }));
      items.push(...await hydrateHistoryValues(runtimeClient(), sessionId, page.items, true));
      if (page.cursor && JSON.stringify(page.cursor) === JSON.stringify(cursor)) throw new Error("Execution cursor did not advance.");
      cursor = page.cursor;
    } while (cursor);
    return items;
  }
  private async readExecutionRefs(sessionId: string, refs: Array<{ kind: string; id: string }>, incoming: Map<string, Map<string, Entity>>, includeHints = false): Promise<void> {
    const page = decode<{ items: Array<{ kind: string; value: Entity }> }>(await runtimeClient().historyCommandGlobal({
      sessionId, requestId: `working-refs:${sessionId}:${Date.now()}`, operation: "execution_refs", payload: { refs, includeHints },
    }));
    const values = await hydrateHistoryValues(runtimeClient(), sessionId, page.items.map(item => item.value), true);
    page.items.forEach((item, index) => {
      const kind = item.kind === "tool" ? "tool_call" : item.kind;
      incoming.get(kind)?.set(values[index].id, values[index]);
    });
  }
  private async refreshSessionChanges(sessionId: string, afterRevision: number, head: { revision: number; generation: number }): Promise<void> {
    let cursor: unknown = null;
    const updates = new Map<string, { kind: string; id: string; deleted: boolean; value: Entity; before?: Entity }>();
    do {
      const page = decode<{ items: Array<{ kind: string; id: string; deleted: boolean; value: Entity }>; cursor: unknown }>(
        await runtimeClient().historyCommandGlobal({ sessionId, requestId: `working-delta:${sessionId}:${Date.now()}`, operation: "history_updates",
          payload: { afterRevision, throughRevision: head.revision, generation: head.generation, cursor } }));
      const before = page.items.map(item => {
        const kind = item.kind === "tool" ? "tool_call" : item.kind === "aux" ? "aux_usage" : item.kind;
        return this.collection(kind).get(item.id);
      });
      const values = await hydrateHistoryValues(runtimeClient(), sessionId, page.items.map(item => item.value), true);
      page.items.forEach((item, index) => {
        const kind = item.kind === "tool" ? "tool_call" : item.kind === "aux" ? "aux_usage" : item.kind;
        const key = `${kind}\0${item.id}`;
        updates.set(key, { ...item, kind, value: values[index], before: updates.get(key)?.before ?? before[index] });
      });
      if (page.cursor && JSON.stringify(page.cursor) === JSON.stringify(cursor)) throw new Error("History updates cursor did not advance.");
      cursor = page.cursor;
    } while (cursor);
    const previousSession = this.sessions.get(sessionId);
    const [snapshotBytes, control] = await readAll([runtimeClient().uiSnapshot(sessionId), patchRuntime(sessionId, "read", {})]);
    if (this.deletedSessions.has(sessionId)) throw new AgentNotFoundError(sessionId);
    const snapshot = decode<{ session: AgentSession; run: AgentRun | null }>(snapshotBytes);
    for (const item of updates.values()) {
      const collection = this.collection(item.kind);
      if (collection.get(item.id) !== item.before) continue;
      if (item.deleted) collection.delete(item.id); else {
        collection.set(item.id, item.value);
        if (item.kind === "message") this.messageSequences.set(sessionId,
          Math.max(this.messageSequences.get(sessionId) ?? 0, Number((item.value as { sequence?: number }).sequence) || 0));
        if (item.kind === "step") this.recordStepAnalytics(item.value as AgentRunStep);
        else if (item.kind === "run") this.recordRunAnalytics(item.value as AgentRun);
        else if (item.kind === "tool_call" && !item.before)
          this.recordToolCallAnalytics(item.value as ToolCallRecord);
        else if (item.kind === "message" && !item.before)
          this.recordUserInputAnalytics(item.value as AgentRuntimeMessage);
      }
    }
    if (this.sessions.get(sessionId) === previousSession) this.sessions.set(sessionId, snapshot.session);
    if (snapshot.run) this.collection("run").set(snapshot.run.id, snapshot.run);
    for (const permission of control.permissions as PermissionDecision[]) this.collection("permission").set(permission.id, permission);
    for (const interaction of control.interactions as Entity[]) this.collection("interaction").set(interaction.id, interaction);
    this.historyCursors.set(sessionId, head);
  }
  




  private evictWorkingSet(keep: string): void {
    while (this.loaded.size > WORKING_SET_LIMIT) {
      const candidate = [...this.loaded]
        .filter(id => id !== keep)
        .filter(id => !this.loading.has(id) && !this.tails.has(id) && !this.failures.has(id))
        .filter(id => {
          const status = this.sessions.get(id)?.status;
          return !!status && EVICTABLE_SESSION_STATUSES.has(status);
        })
        .sort((a, b) => (this.loadedAt.get(a) ?? 0) - (this.loadedAt.get(b) ?? 0))[0];
      if (!candidate) return;
      this.dropWorkingSet(candidate);
    }
  }
  private dropWorkingSet(sessionId: string): void {
    for (const records of this.entities.values())
      for (const [recordId, record] of records)
        if (record.sessionId === sessionId) records.delete(recordId);
    this.loaded.delete(sessionId);
    this.historyCursors.delete(sessionId);
    this.executionBoundaries.delete(sessionId);
    this.messageSequences.delete(sessionId);
    this.loadedAt.delete(sessionId);
    this.summaryLeases.delete(sessionId);
  }
  
  async hydrateSessionSummary(sessionId: string, force = false): Promise<void> {
    if (this.deletedSessions.has(sessionId)) throw new AgentNotFoundError(sessionId);
    const lease = this.summaryLeases.get(sessionId);
    if (!force && lease && Date.now() - lease.at < AgentRuntimeStore.SUMMARY_LEASE_MS)
      return lease.task;
    const task = this.readSessionSummary(sessionId);
    this.summaryLeases.set(sessionId, { at: Date.now(), task });
    if (this.summaryLeases.size > 128)
      this.summaryLeases.delete(this.summaryLeases.keys().next().value!);
    try {
      await task;
    } catch (error) {
      if (this.summaryLeases.get(sessionId)?.task === task)
        this.summaryLeases.delete(sessionId);
      throw error;
    }
  }
  private async readSessionSummary(sessionId: string): Promise<void> {
    await this.flushSession(sessionId);
    const previous = this.sessions.get(sessionId);
    const snapshot = decode<{ session: AgentSession }>(await runtimeClient().uiSnapshot(sessionId));
    if (this.deletedSessions.has(sessionId)) throw new AgentNotFoundError(sessionId);
    if (this.sessions.get(sessionId) === previous && isIndexedSession(snapshot.session)) this.sessions.set(sessionId, snapshot.session);
  }
  private collection(kind: string): Map<string, Entity> {
    let map = this.entities.get(kind);
    if (!map) {
      map = new Map();
      this.entities.set(kind, map);
    }
    return map;
  }
  getRecord<T extends Entity>(kind: string, id: string): T | undefined {
    const value = this.collection(kind).get(id);
    return value ? copy(value as T) : undefined;
  }
  private requireRecord<T extends Entity>(kind: string, id: string): T {
    const record = this.getRecord<T>(kind, id);
    if (!record) throw new AgentNotFoundError(id);
    return record;
  }
  listRecords<T extends Entity>(kind: string, sessionId: string): T[] {
    return [...this.collection(kind).values()]
      .filter((value) => value.sessionId === sessionId)
      .map((value) => copy(value as T));
  }
  





  patchRecord<T extends Entity>(
    kind: string,
    value: T,
    patch: Record<string, unknown>,
  ): T {
    const snapshot = copy(value);
    this.set(this.collection(kind), value.id, snapshot);
    const scope = value.sessionId ?? `context:${value.id}`;
    this.summaryLeases.delete(scope);
    if (Object.keys(patch).length)
      this.queue(scope, () =>
        persistWorkChange(scope, kind, snapshot, patch, this.tryGetSession(scope)?.projectId),
      );
    return copy(value);
  }
  saveRecord<T extends Entity>(kind: string, value: T): T {
    const snapshot = copy(value);
    this.set(this.collection(kind), value.id, snapshot);
    const scope = value.sessionId ?? `context:${value.id}`;
    this.summaryLeases.delete(scope);
    this.queue(scope, async () => {
      await persistEntity(
        scope,
        `runtime.${kind}`,
        { ...snapshot, sessionId: scope },
        this.tryGetSession(scope)?.projectId,
      );
      if (kind === "aux_usage" && "completedAt" in snapshot && typeof snapshot.completedAt === "string")
        await markAuxiliaryUsageActivity(scope, snapshot.id);
    });
    return copy(value);
  }
  createSession(session: AgentSession): AgentSession {
    this.set(this.sessions, session.id, copy(session));
    const alreadyLoaded = this.loaded.has(session.id);
    this.staged?.undo.push(() => {
      if (!alreadyLoaded) this.loaded.delete(session.id);
    });
    this.loaded.add(session.id);
    this.touchLoaded(session.id);
    const snapshot = copy(session);
    this.queue(session.id, () => seedSession(snapshot));
    if (session.parentSessionId) {
      const parent = this.getSession(session.parentSessionId);
      this.updateSession(parent.id, {
        childSessionIds: [...new Set([...parent.childSessionIds, session.id])],
        ...(session.sessionMetadata?.subagentKind === "side-chat" ? {} : { updatedAt: session.createdAt }),
      });
    }
    return copy(session);
  }
  getSession(id: string): AgentSession {
    const session = this.tryGetSession(id);
    if (!session) throw new AgentNotFoundError(id);
    return session;
  }
  tryGetSession(id: string): AgentSession | undefined {
    const value = this.sessions.get(id);
    return value &&
      !value.sessionMetadata?.archivedAt &&
      !value.sessionMetadata?.deletedAt
      ? copy(value)
      : undefined;
  }
  updateSession(id: string, patch: Partial<AgentSession>): AgentSession {
    const current = this.sessions.get(id);
    if (!current) throw new AgentNotFoundError(id);
    const next = { ...current, ...copy(patch) };
    this.set(this.sessions, id, next);
    const storedPatch = copy(patch);
    this.queue(id, async () => {
      await patchRuntime(id, "session_patch", { patch: storedPatch });
    });
    const notify = () =>
      emitRuntimeBusEvent({ type: "session_changed", sessionId: id, patch });
    if (this.staged) this.staged.writes.push(notify);
    else notify();
    return copy(next);
  }
  updateSessionMetadata(
    id: string,
    patch: Record<string, unknown>,
  ): AgentSession {
    const current = this.getSession(id);
    const next = { ...current, sessionMetadata: { ...current.sessionMetadata, ...copy(patch) } };
    this.set(this.sessions, id, next);
    const storedPatch = copy(patch);
    
    this.queue(id, () => patchRuntime(id, "session_patch", { patch: { sessionMetadata: storedPatch } }).then(() => undefined));
    const notify = () => emitRuntimeBusEvent({ type: "session_changed", sessionId: id,
      patch: { sessionMetadata: storedPatch } });
    if (this.staged) this.staged.writes.push(notify); else notify();
    return copy(next);
  }
  

  private sessionAnalytics(sessionId: string): SessionAnalytics | null {
    const session = this.sessions.get(sessionId);
    return session
      ? readSessionAnalytics(session.sessionMetadata?.runtimeAnalytics)
      : null;
  }
  private writeSessionAnalytics(
    sessionId: string,
    next: SessionAnalytics | null,
  ): void {
    if (!next) return;
    const session = this.sessions.get(sessionId);
    if (
      !session ||
      usesFlowHistoryAnalytics(session) ||
      session.sessionMetadata?.archivedAt ||
      session.sessionMetadata?.deletedAt
    )
      return;
    const raw = session.sessionMetadata?.runtimeAnalytics;
    const current = readSessionAnalytics(raw);
    
    
    if (current?.mirroredActivity || (current && JSON.stringify(current) === JSON.stringify(next))) return;
    const patch = { runtimeAnalytics: next };
    this.set(this.sessions, sessionId, { ...session, sessionMetadata: { ...session.sessionMetadata, ...patch } });
    this.queue(sessionId, async () => {
      try {
        await patchRuntime(sessionId, "session_patch", {
          patch: { sessionMetadata: patch },
          expectedMetadata: { key: "runtimeAnalytics", value: raw ?? null },
        });
        emitRuntimeBusEvent({ type: "session_changed", sessionId, patch: { sessionMetadata: patch } });
      } catch (error) {
        if (!String(error).includes("METADATA_CONFLICT")) throw error;
        
        
        const snapshot = decode<{ session: AgentSession }>(await runtimeClient().uiSnapshot(sessionId));
        const local = this.sessions.get(sessionId);
        if (local?.sessionMetadata?.runtimeAnalytics === next) {
          this.sessions.set(sessionId, {
            ...local,
            sessionMetadata: { ...local.sessionMetadata, runtimeAnalytics: snapshot.session.sessionMetadata?.runtimeAnalytics },
          });
        }
      }
    });
  }
  private recordStepAnalytics(step: AgentRunStep): void {
    const next = withStepAnalytics(
      this.sessionAnalytics(step.sessionId),
      step,
    );
    if (next) this.writeSessionAnalytics(step.sessionId, next);
  }
  private recordRunAnalytics(run: AgentRun): void {
    const next = withCompletedRunAnalytics(
      this.sessionAnalytics(run.sessionId),
      run,
      this.listRunSteps(run.id).length,
    );
    if (next) this.writeSessionAnalytics(run.sessionId, next);
  }
  private recordToolCallAnalytics(call: ToolCallRecord): void {
    const current = this.sessionAnalytics(call.sessionId);
    if (!current && !this.sessions.has(call.sessionId)) return;
    this.writeSessionAnalytics(
      call.sessionId,
      withToolCallAnalytics(current, call.toolId),
    );
  }
  private recordUserInputAnalytics(message: AgentRuntimeMessage): void {
    if (!isUserInputMessage(message)) return;
    this.writeSessionAnalytics(
      message.sessionId,
      withUserInputAnalytics(this.sessionAnalytics(message.sessionId), message.id),
    );
    this.touchLastUserMessageAt(message.sessionId, message.createdAt);
  }
  



  private touchLastUserMessageAt(sessionId: string, at: string): void {
    const session = this.sessions.get(sessionId);
    if (!session || !at || session.sessionMetadata?.archivedAt || session.sessionMetadata?.deletedAt) return;
    if (session.lastUserMessageAt && session.lastUserMessageAt >= at) return;
    this.updateSession(sessionId, { lastUserMessageAt: at });
  }
  listSessionBadges(projectIds: string[]) {
    return this.listSessions({ limit: Infinity })
      .filter((s) => projectIds.includes(s.projectId) && !s.parentSessionId)
      .map(({ id, projectId, status, updatedAt }) => ({
        id,
        projectId,
        status,
        updatedAt,
      }));
  }
  listSessions(
    filter: {
      projectId?: string;
      nodeId?: string;
      status?: string;
      limit?: number;
      includePreparing?: boolean;
    } = {},
  ): AgentSession[] {
    return [...this.sessions.values()]
      .filter(
        (s) => !s.sessionMetadata?.archivedAt && !s.sessionMetadata?.deletedAt && (filter.includePreparing || !s.sessionMetadata?.forkPreparing),
      )
      .filter(
        (s) =>
          (!filter.projectId || s.projectId === filter.projectId) &&
          (!filter.nodeId || s.nodeId === filter.nodeId) &&
          (!filter.status || s.status === filter.status),
      )
      .sort(compareSessionsForList)
      .slice(0, filter.limit ?? 50)
      .map(copy);
  }
  listSessionsPage(
    filter: { projectId?: string; nodeId?: string; status?: string } = {},
    page = { limit: 50, offset: 0 },
  ) {
    const all = this.listSessions({
      ...filter,
      status: undefined,
      limit: Infinity,
    })
      .map(projectSessionState)
      .filter((s) => !filter.status || s.status === filter.status)
      .sort(compareSessionsForPage);
    const countByStatus: Record<string, number> = {};
    for (const s of all)
      countByStatus[s.status] = (countByStatus[s.status] ?? 0) + 1;
    return {
      items: all.slice(page.offset, page.offset + Math.max(0, page.limit)),
      totalCount: all.length,
      countByStatus,
    };
  }
  listSessionTree(id: string): AgentSession[] {
    const root = this.getSession(id);
    
    const visible = new Map<string, AgentSession>();
    const childrenOf = new Map<string, AgentSession[]>();
    for (const session of this.sessions.values()) {
      if (session.sessionMetadata?.archivedAt || session.sessionMetadata?.deletedAt || session.sessionMetadata?.forkPreparing)
        continue;
      visible.set(session.id, session);
      if (!session.parentSessionId) continue;
      const siblings = childrenOf.get(session.parentSessionId) ?? [];
      siblings.push(session);
      childrenOf.set(session.parentSessionId, siblings);
    }
    const order = [...visible.values()].sort(compareSessionsForList);
    const rank = new Map(order.map((session, index) => [session.id, index]));
    const result: AgentSession[] = [];
    const seen = new Set<string>();
    const visit = (session: AgentSession) => {
      if (seen.has(session.id)) return;
      seen.add(session.id);
      result.push(session.id === root.id ? root : copy(session));
      const next = new Map<string, AgentSession>();
      for (const child of childrenOf.get(session.id) ?? []) next.set(child.id, child);
      for (const childId of session.childSessionIds) {
        const child = visible.get(childId);
        if (child) next.set(child.id, child);
      }
      for (const child of [...next.values()].sort((a, b) => rank.get(a.id)! - rank.get(b.id)!))
        visit(child);
    };
    visit(root);
    return result;
  }
  archiveSessionTree(id: string): SessionArchiveResult {
    const items = this.listSessionTree(id),
      archivedAt = nowIso();
    const archivedIds = new Set(items.map((session) => session.id));
    
    for (const session of this.listSessions({ limit: Infinity })) {
      if (archivedIds.has(session.id)) continue;
      const childSessionIds = session.childSessionIds.filter(
        (childId) => !archivedIds.has(childId),
      );
      if (childSessionIds.length !== session.childSessionIds.length)
        this.updateSession(session.id, { childSessionIds });
    }
    for (const s of items)
      notifySessionRetired({ session: s, reason: "archived" });
    for (const s of items)
      this.updateSessionMetadata(s.id, { archivedAt, archiveBatchId: id });
    for (const s of items)
      emitRuntimeBusEvent({ type: "session_archived", sessionId: s.id });
    return {
      archiveBatchId: id,
      archivedAt,
      archivedSessionIds: items.map((s) => s.id),
    };
  }
  listArchivedBatches(
    filter: { projectId?: string; query?: string } = {},
    page = { limit: 50, offset: 0 },
  ): { items: SessionArchiveBatch[]; totalCount: number } {
    const all = [...this.sessions.values()]
      .filter(
        (s) =>
          s.sessionMetadata?.archiveBatchId === s.id &&
          s.sessionMetadata.archivedAt &&
          !s.sessionMetadata.deletedAt,
      )
      .filter(
        (s) =>
          (!filter.projectId || s.projectId === filter.projectId) &&
          (!filter.query ||
            `${s.title} ${s.prompt}`
              .toLowerCase()
              .includes(filter.query.toLowerCase())),
      )
      .map((s) => ({
        archiveBatchId: s.id,
        rootSessionId: s.id,
        title: s.title,
        prompt: s.prompt,
        projectId: s.projectId,
        archivedAt: String(s.sessionMetadata!.archivedAt),
        sessionCount: [...this.sessions.values()].filter(
          (x) => x.sessionMetadata?.archiveBatchId === s.id,
        ).length,
      }))
      .sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
    return {
      items: all.slice(page.offset, page.offset + page.limit),
      totalCount: all.length,
    };
  }
  restoreArchivedBatch(id: string): string[] {
    const restored = [...this.sessions.values()].filter(
      (s) =>
        s.sessionMetadata?.archiveBatchId === id &&
        !s.sessionMetadata?.deletedAt,
    );
    if (!restored.some((s) => s.id === id)) throw new AgentNotFoundError(id);
    for (const s of restored)
      this.updateSession(s.id, {
        sessionMetadata: {
          ...s.sessionMetadata,
          archivedAt: null,
          archiveBatchId: null,
        },
      });
    return restored.map((s) => s.id);
  }
  listExpiredArchiveBatchIds(cutoff: string) {
    return this.listArchivedBatches({}, { limit: Infinity, offset: 0 })
      .items.filter((s) => s.archivedAt < cutoff)
      .map((s) => s.archiveBatchId);
  }
  deleteArchivedBatch(id: string) {
    return this.deleteSessionTree(id, id);
  }
  deleteSessionTree(id: string, archivedBatchId?: string): string[] {
    const items = archivedBatchId
      ? [...this.sessions.values()].filter(
          (s) => s.sessionMetadata?.archiveBatchId === archivedBatchId,
        )
      : this.listSessionTree(id);
    const deletedIds = new Set(items.map((session) => session.id));
    for (const session of this.listSessions({ limit: Infinity })) {
      if (deletedIds.has(session.id)) continue;
      const childSessionIds = session.childSessionIds.filter(
        (childId) => !deletedIds.has(childId),
      );
      if (childSessionIds.length !== session.childSessionIds.length)
        this.updateSession(session.id, { childSessionIds });
    }
    
    for (const s of items)
      notifySessionRetired({ session: s, reason: "deleted" });
    for (const s of items) {
      this.updateSession(s.id, {
        sessionMetadata: { ...s.sessionMetadata, deletedAt: nowIso() },
      });
    }
    this.forgetDeletedSessions([...deletedIds]);
    return items.map((s) => s.id);
  }
  
  forgetDeletedSessions(sessionIds: string[]): void {
    const deletedIds = new Set(sessionIds);
    for (const sessionId of deletedIds) {
      this.deletedSessions.add(sessionId);
      this.summaryLeases.delete(sessionId);
      sessionLiveBus.cleanup(sessionId);
      emitRuntimeBusEvent({ type: "session_deleted", sessionId });
    }
    
    for (const records of this.entities.values())
      for (const [recordId, record] of records)
        if (record.sessionId && deletedIds.has(record.sessionId))
          records.delete(recordId);
    for (const sessionId of deletedIds) {
      this.sessions.delete(sessionId);
      this.loaded.delete(sessionId);
      this.historyCursors.delete(sessionId);
      this.executionBoundaries.delete(sessionId);
      this.messageSequences.delete(sessionId);
      this.loadedAt.delete(sessionId);
      this.tails.delete(sessionId);
      this.failures.delete(sessionId);
    }
  }
  
  acceptMessageProjection(message: AgentRuntimeMessage & { sequence?: number }): void {
    const prior = this.getRecord<AgentRuntimeMessage>("message", message.id);
    if (message.metadata.source === "subagent_summary" &&
        Number(prior?.metadata.eventSeq ?? 0) > Number(message.metadata.eventSeq ?? 0)) return;
    this.collection("message").set(message.id, copy(message));
    this.messageSequences.set(message.sessionId, Math.max(this.messageSequences.get(message.sessionId) ?? 0, message.sequence ?? 0));
    if (!prior) this.recordUserInputAnalytics(message);
  }
  appendMessage(message: AgentRuntimeMessage): AgentRuntimeMessage {
    const prior = this.getRecord<AgentRuntimeMessage & { sequence?: number }>(
      "message",
      message.id,
    );
    const sequence = prior?.sequence ?? (this.messageSequences.get(message.sessionId) ?? 0) + 1;
    this.messageSequences.set(message.sessionId, Math.max(sequence, this.messageSequences.get(message.sessionId) ?? 0));
    const saved = this.saveRecord("message", { ...message, sequence });
    if (!prior) this.recordUserInputAnalytics(saved);
    return saved;
  }
  getMessage(sessionId: string, id: string): AgentRuntimeMessage | undefined {
    const m = this.getRecord<AgentRuntimeMessage>("message", id);
    return m?.sessionId === sessionId ? m : undefined;
  }
  listMessages(id: string) {
    return this.listRecords<AgentRuntimeMessage & { sequence?: number }>(
      "message",
      id,
    ).sort(
      (a, b) =>
        (a.sequence ?? 0) - (b.sequence ?? 0) ||
        a.createdAt.localeCompare(b.createdAt),
    );
  }
  appendEvents(events: readonly RuntimeEvent[]) {
    return events.map((e) => this.appendEvent(e));
  }
  appendEvent(event: RuntimeEvent) {
    return this.saveRecord("event", event);
  }
  listEvents(id: string, after?: string): RuntimeEvent[] {
    const all = this.listRecords<RuntimeEvent>("event", id).sort((a, b) =>
      a.timestamp.localeCompare(b.timestamp),
    );
    return after ? all.slice(all.findIndex((e) => e.id === after) + 1) : all;
  }
  getLatestEventByType(
    id: string,
    type: RuntimeEvent["type"],
  ): RuntimeEvent | null {
    return this.getLatestEventOfTypes(id, [type]);
  }
  getLatestEventOfTypes(
    id: string,
    types: RuntimeEvent["type"][],
  ): RuntimeEvent | null {
    return (
      this.listEvents(id)
        .filter((e) => types.includes(e.type))
        .at(-1) ?? null
    );
  }
  countEventsAfter(id: string, after: string, type: RuntimeEvent["type"]) {
    return this.listEvents(id, after).filter((e) => e.type === type).length;
  }
  appendRun(run: AgentRun): AgentRun {
    const saved = this.saveRecord("run", run),
      snapshot = copy(saved);
    this.queue(run.sessionId, async () => {
      const current = decode<{ run: AgentRun | null }>(
        await runtimeClient().uiSnapshot(run.sessionId),
      );
      if (current.run?.id === run.id) {
        const {
          id: _id,
          sessionId: _sessionId,
          startedAt: _startedAt,
          ...patch
        } = snapshot;
        await patchRuntime(run.sessionId, "run_patch", {
          runId: run.id,
          patch,
        });
      }
    });
    return saved;
  }
  acceptRunProjection(run: AgentRun): void {
    this.collection("run").set(run.id, copy(run));
    this.recordRunAnalytics(run);
  }

  
  acceptSettledStepProjection(step: AgentRunStep): void {
    this.collection("step").set(step.id, copy(step));
    this.recordStepAnalytics(step);
  }
  getRun(id: string) {
    return this.requireRecord<AgentRun>("run", id);
  }
  
  tryGetRun(id: string) {
    return this.getRecord<AgentRun>("run", id);
  }
  updateRun(id: string, patch: Partial<AgentRun>): AgentRun {
    const current = this.getRun(id);
    const next = this.appendRun({
      ...current,
      ...patch,
      metadata: { ...current.metadata, ...patch.metadata },
    });
    this.recordRunAnalytics(next);
    return next;
  }
  listRuns(id: string) {
    return this.listRecords<AgentRun>("run", id).sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt),
    );
  }
  appendRunStep(step: AgentRunStep) {
    const saved = this.saveRecord("step", this.trackStepExecutionTime(step));
    this.recordStepAnalytics(saved);
    return saved;
  }
  











  private trackStepExecutionTime(step: AgentRunStep): AgentRunStep {
    const prior = this.collection("step").get(step.id) as AgentRunStep | undefined;
    const now = Date.now();
    const priorMetadata = (prior?.metadata ?? {}) as Record<string, unknown>;
    const metadata: Record<string, unknown> = { ...step.metadata };
    const parkedNow = isParkedStep(step);
    const recorded = (value: unknown) =>
      typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
    const storedMs = (key: string) => recorded(priorMetadata[key]);
    const storedSince = (key: string) =>
      typeof priorMetadata[key] === "string" ? priorMetadata[key] as string : null;
    const trackWindow = (msKey: string, sinceKey: string, window: WaitWindow) => {
      if (window.ms > 0) metadata[msKey] = window.ms;
      else delete metadata[msKey];
      if (window.since) metadata[sinceKey] = window.since;
      else delete metadata[sinceKey];
    };
    
    trackWindow("analyticsParkedMs", "analyticsParkedSince", accumulateWaitWindow(
      {
        ms: Math.max(storedMs("analyticsParkedMs"), recorded(metadata.analyticsParkedMs)),
        since: storedSince("analyticsParkedSince"),
      },
      parkedNow,
      now,
    ));
    trackWindow("analyticsUserWaitMs", "analyticsUserWaitSince", accumulateWaitWindow(
      { ms: storedMs("analyticsUserWaitMs"), since: storedSince("analyticsUserWaitSince") },
      isAwaitingUser(step),
      now,
    ));
    
    if (!parkedNow && step.status === "running") {
      metadata.analyticsLastActiveAt = new Date(now).toISOString();
    }
    if (JSON.stringify(metadata) === JSON.stringify(step.metadata)) return step;
    return { ...step, metadata };
  }
  getRunStep(id: string) {
    return this.requireRecord<AgentRunStep>("step", id);
  }
  
  tryGetRunStep(id: string) {
    return this.getRecord<AgentRunStep>("step", id);
  }
  updateRunStep(id: string, patch: Partial<AgentRunStep>) {
    return this.appendRunStep({ ...this.getRunStep(id), ...patch });
  }
  listRunSteps(id: string) {
    return [...this.collection("step").values()]
      .filter((s) => (s as AgentRunStep).runId === id)
      .map((v) => copy(v as AgentRunStep))
      .sort((a, b) => a.index - b.index);
  }
  listSessionSteps(id: string) {
    return this.listRecords<AgentRunStep>("step", id).sort(
      (a, b) => a.startedAt.localeCompare(b.startedAt) || a.index - b.index,
    );
  }
  appendRunPart(part: AgentRunPart) {
    return this.saveRecord("part", part);
  }
  listRunParts(id: string) {
    return [...this.collection("part").values()]
      .filter((p) => (p as AgentRunPart).stepId === id)
      .map((v) => copy(v as AgentRunPart))
      .sort((a, b) => a.sequence - b.sequence);
  }
  
  listSessionParts(sessionId: string) {
    return this.listRecords<AgentRunPart>("part", sessionId).sort(
      (a, b) => a.sequence - b.sequence,
    );
  }
  nextRunPartSequence(id: string) {
    return Math.max(0, ...this.listRunParts(id).map((p) => p.sequence)) + 1;
  }
  appendToolCall(call: ToolCallRecord) {
    const existed = this.collection("tool_call").has(call.id);
    const saved = this.saveRecord("tool_call", call);
    if (!existed) this.recordToolCallAnalytics(saved);
    return saved;
  }
  updateToolCall(
    sessionId: string,
    id: string,
    patch: Partial<ToolCallRecord>,
  ) {
    return this.appendToolCall({
      ...this.getToolCall(sessionId, id),
      ...patch,
    });
  }
  getToolCall(sessionId: string, id: string) {
    const call = this.requireRecord<ToolCallRecord>("tool_call", id);
    if (call.sessionId !== sessionId) throw new AgentNotFoundError(id);
    return call;
  }
  
  tryGetToolCall(sessionId: string, id: string) {
    const call = this.getRecord<ToolCallRecord>("tool_call", id);
    return call?.sessionId === sessionId ? call : undefined;
  }
  listToolInvocationRows(
    id: string,
  ): Array<
    Pick<ToolCallRecord, "toolId" | "category" | "startedAt" | "inputRef">
  > {
    return this.listToolCalls(id).map(
      ({ toolId, category, startedAt, inputRef }) => ({
        toolId,
        category,
        startedAt,
        inputRef: toolId === "skill.load" ? inputRef : null,
      }),
    );
  }
  listToolCalls(id: string) {
    return this.listRecords<ToolCallRecord>("tool_call", id).sort((a, b) =>
      a.startedAt.localeCompare(b.startedAt),
    );
  }
  listRunToolCalls(id: string) {
    
    return [...this.collection("tool_call").values()]
      .filter((c) => (c as ToolCallRecord).runId === id)
      .map((v) => copy(v as ToolCallRecord))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }
  appendPermission(decision: PermissionDecision) {
    const record = this.saveRecord("permission", decision);
    this.enqueueControl(decision.sessionId, `permission-request:${decision.id}`, 'permission_request', record);
    return record;
  }
  updatePermission(
    sessionId: string,
    id: string,
    patch: Partial<PermissionDecision>,
  ) {
    const current = this.requireRecord<PermissionDecision>("permission", id);
    if (current.sessionId !== sessionId) throw new AgentNotFoundError(id);
    return this.saveRecord('permission', { ...current, ...patch });
  }
  listPermissions(id: string) {
    return this.listRecords<PermissionDecision>("permission", id);
  }
  findPermissionByResumeToken(id: string, token: string) {
    return this.listPermissions(id).find((p) => p.resumeToken === token);
  }
  appendArtifact(artifact: EvidenceArtifact) {
    return this.saveRecord("artifact", artifact);
  }
  listArtifacts(id: string) {
    return this.listRecords<EvidenceArtifact>("artifact", id);
  }
  saveContextBundle(bundle: AgentContextBundle) {
    return this.saveRecord("context", bundle);
  }
  getContextBundle(id: string) {
    return this.requireRecord<AgentContextBundle>("context", id);
  }
  



  tryGetContextBundle(id: string): AgentContextBundle | null {
    return this.getRecord<AgentContextBundle>("context", id) ?? null;
  }
  saveThinkingSummary(summary: ThinkingSummary) {
    return this.saveRecord("thinking", summary);
  }
  getThinkingSummary(id: string) {
    return this.requireRecord<ThinkingSummary>("thinking", id);
  }
  saveCompactionRecord(record: CompactionRecord) {
    return this.saveRecord("compaction", record);
  }
  getLatestCompactionRecord(id: string): CompactionRecord | null {
    return (
      this.listRecords<CompactionRecord>("compaction", id).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      )[0] ?? null
    );
  }
  getSessionStats(
    sessionId: string,
    options: { configuredContextLimit?: number | null } = {},
  ): {
    work: Pick<WorkRecord, "id" | "status" | "remaining" | "reason"> | null;
    roundCount: number;
    averageStepsPerCompletedRun: number | null;
    contextComposition: ContextComposition | null;
    context: SessionUsageProjection["context"] & { compactedTokens?: number };
    contextCompaction?: ContextCompactionState;
    cache: SessionUsageProjection["cache"];
    usage: SessionUsageProjection["usage"];
    coverage: SessionUsageProjection["coverage"];
    tokenUsage: { input: number; output: number; total: number };
    contextLimit: number;
    contextLimitKnown: boolean;
    contextUsedPercent: number;
    toolCallCount: number;
    runningDuration: number;
    status: string;
    activeSubAgentCount: number;
  } {
    const session = this.getSession(sessionId);
    const projected = projectSessionUsage(
      sessionId,
      this.listSessionTree(sessionId).map((s) => s.id),
      this,
    );
    const contextCompaction = session.sessionMetadata?.contextCompaction as
      | ContextCompactionState
      | undefined;
    const compactedTokens =
      contextCompaction?.status === "completed" &&
      contextCompaction.requestId === projected.context.requestId
        ? contextCompaction.compressedTokens
        : undefined;
    const input = compactedTokens ?? projected.context.inputTokens ?? 0;
    const recordedLimit = this.listRuns(sessionId)
      .map((r) => r.metadata.contextLimit)
      .find((v) => typeof v === "number" && v > 0) as number | undefined;
    
    
    const sessionLimit = session.sessionMetadata?.contextLimit;
    const recordedWindow =
      typeof sessionLimit === "number" && sessionLimit > 0
        ? sessionLimit
        : undefined;
    const known =
      projected.reportedWindow ??
      options.configuredContextLimit ??
      recordedWindow ??
      recordedLimit;
    const limit = known ?? 200_000;
    const activeWorkId = session.sessionMetadata?.activeWorkId;
    const work =
      typeof activeWorkId === "string"
        ? this.getRecord<WorkRecord>("work", activeWorkId)
        : undefined;
    const runs = this.listRuns(sessionId).filter(
      (r) => r.status === "completed",
    );
    return {
      work: work
        ? {
            id: work.id,
            status: work.status,
            remaining: work.remaining,
            reason: work.reason,
          }
        : null,
      roundCount: this.listSessionSteps(sessionId).length,
      averageStepsPerCompletedRun: runs.length
        ? runs.reduce((n, r) => n + this.listRunSteps(r.id).length, 0) /
          runs.length
        : null,
      contextComposition: projected.contextComposition,
      context: {
        ...projected.context,
        ...(compactedTokens === undefined ? {} : { compactedTokens }),
      },
      contextCompaction,
      cache: projected.cache,
      usage: projected.usage,
      coverage: projected.coverage,
      tokenUsage: { input, output: projected.usage.self.output, total: input },
      contextLimit: limit,
      contextLimitKnown: known != null,
      contextUsedPercent: Math.min(100, Math.round((input / limit) * 100)),
      toolCallCount: this.listToolCalls(sessionId).length,
      runningDuration: projected.durationMs,
      status: session.status,
      activeSubAgentCount: session.childSessionIds.filter(
        (id) => this.tryGetSession(id)?.status === "running",
      ).length,
    };
  }
  recoverOrphanedSessions(): number {
    const sessions = this.listSessions({ limit: Infinity }).filter((s) =>
      ["running", "queued", "waiting_permission"].includes(s.status),
    );
    for (const s of sessions)
      this.updateSession(s.id, {
        status: "interrupted",
        activeRunId: null,
        updatedAt: nowIso(),
        blockedReason: "Server restarted.",
      });
    return sessions.length;
  }
  reset(): void {
    this.deletedSessions.clear();
    this.sessions.clear();
    this.entities.clear();
    this.loaded.clear();
    this.historyCursors.clear();
    this.executionBoundaries.clear();
    this.messageSequences.clear();
    this.loadedAt.clear();
    this.failures.clear();
    this.tails.clear();
  }
  hashArgs(args: unknown): string {
    return createHash("sha256")
      .update(JSON.stringify(args ?? null))
      .digest("hex");
  }
}
export const agentRuntimeStore = new AgentRuntimeStore();
