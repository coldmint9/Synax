import { randomUUID } from 'node:crypto';
import type {
  ContextContributionInput,
  ContextSection,
  CorrectionStatus,
  MemoryHit,
  MemoryQuery,
  MemoryRecord,
  MemoryScope,
  MemoryWriteCandidate,
  MemoryWriteResult,
  GuardSpec,
} from './contracts.js';
import { approximateTokens, silentLogger, systemClock } from './ports.js';
import type { Clock, MemoryLogger, TokenCounter } from './ports.js';
import { buildMemoryIndex, rankBm25 } from './ranking-bm25.js';
import type { MemorySearchIndex } from './ranking-bm25.js';
import {
  PROJECT_BRIEF_BUDGET_TOKENS,
  USER_PROFILE_BUDGET_TOKENS,
  projectProjectBrief,
  projectUserProfile,
} from './profile.js';
import { MEMORY_GUARDS_BUDGET_TOKENS, guardSpecs, projectGuards } from './guards.js';
import { memoryScopeOf, sameMemoryOwner } from './scope.js';
import { MemoryStore } from './store/jsonl-store.js';
import { planLegacyPreferenceReclassification } from './migration.js';
import {
  EVICT_TO,
  MAX_ACTIVE_PER_PROJECT,
  combineConfidence,
  decideMerge,
  evictionVictims,
  memoryKey,
  mergeCorrection,
  rejectionOf,
} from './write.js';













export const DEFAULT_INJECTION_BUDGET = 600;





export const MEMORY_STANDING_BUDGET_TOKENS =
  USER_PROFILE_BUDGET_TOKENS + PROJECT_BRIEF_BUDGET_TOKENS + MEMORY_GUARDS_BUDGET_TOKENS;

export const MEMORY_INJECTION_TOKEN_CAP = MEMORY_STANDING_BUDGET_TOKENS + DEFAULT_INJECTION_BUDGET;
export const DEFAULT_ITEM_CHARS = 800;
export const PROJECT_MEMORY_SECTION_ID = 'project-memory' as const;
export const PROJECT_MEMORY_LABEL = '项目记忆';

export interface MemoryServiceOptions {
  rootDir: string;
  logger?: MemoryLogger;
  counter?: TokenCounter;
  clock?: Clock;
  budgetTokens?: number;
  itemChars?: number;
  maxActivePerProject?: number;
  evictTo?: number;
  
  readOnly?: boolean;
}

export interface InjectionPlanResult {
  content: string;
  includedIds: string[];
  tokens: number;
  sections: ContextSection[];
}

export interface CorrectionListFilter {
  
  projectId?: string;
  
  scope?: MemoryScope;
  subjectId?: string;
  
  status?: CorrectionStatus | 'any';
  limit?: number;
}


const SEEN_IN_LIMIT = 8;

function mergeSeenIn(existing: MemoryRecord, sessionId: string | null): string[] {
  const seen = existing.seenIn ?? [];
  if (!sessionId || seen.includes(sessionId) || seen.length >= SEEN_IN_LIMIT) return seen;
  return [...seen, sessionId];
}


const RETRIEVAL_SESSION_LIMIT = 64;

export class MemoryService {
  private readonly store: MemoryStore;
  private readonly logger: MemoryLogger;
  private readonly counter: TokenCounter;
  private readonly clock: Clock;
  private readonly maxActivePerProject: number;
  private readonly evictTo: number;
  private index: MemorySearchIndex | null = null;
  private indexRevision = -1;
  private opened = false;
  
  private readonly retrievalSessions = new Map<string, Set<string>>();

  constructor(options: MemoryServiceOptions) {
    this.logger = options.logger ?? silentLogger;
    this.counter = options.counter ?? approximateTokens;
    this.clock = options.clock ?? systemClock;
    this.maxActivePerProject = options.maxActivePerProject ?? MAX_ACTIVE_PER_PROJECT;
    this.evictTo = options.evictTo ?? EVICT_TO;
    this.store = new MemoryStore({
      rootDir: options.rootDir,
      logger: this.logger,
      ...(options.readOnly ? { readOnly: true } : {}),
    });
  }

  open() {
    const opened = this.store.open();
    this.opened = true;
    return opened;
  }

  close(): void {
    this.store.release();
  }

  get records(): MemoryRecord[] {
    return this.store.all;
  }

  

  write(candidate: MemoryWriteCandidate): MemoryWriteResult {
    this.assertOpen();
    if (this.store.isReadOnly) return { status: 'rejected', reason: 'read-only' };
    const rejection = rejectionOf(candidate);
    if (rejection) return { status: 'rejected', reason: rejection };

    const now = this.clock.now();
    const key = memoryKey(candidate);
    const existing = this.store.all.find(
      (record) =>
        record.status === 'active' &&
        record.key === key &&
        sameMemoryOwner(record, candidate),
    );

    this.ensureCapacity(candidate.projectId, now);

    if (!existing) {
      const record = this.build(candidate, key, now, []);
      this.store.append([record]);
      return { status: 'created', record };
    }

    
    if (candidate.kind === 'correction' || existing.correction) {
      const record = this.mergeCorrectionRecord(existing, candidate, now);
      this.store.append([record]);
      return { status: 'merged', record };
    }

    const decision = decideMerge(existing, candidate);
    const source = candidate.origin.source ?? 'agent';
    
    const distilledRepeat = existing.origin.source === 'distilled' && source === 'distilled';
    if (decision.action === 'merged' || distilledRepeat) {
      const seenIn = mergeSeenIn(existing, candidate.origin.sessionId);
      const newSession = seenIn.length > (existing.seenIn?.length ?? 0);
      const record: MemoryRecord = {
        ...existing,
        content: decision.action === 'merged' ? decision.content : existing.content,
        
        confidence:
          distilledRepeat && !newSession
            ? existing.confidence
            : combineConfidence(existing.confidence, candidate.confidence ?? 0.7),
        tags: [...new Set([...existing.tags, ...(candidate.tags ?? [])])].slice(0, 8),
        updatedAt: now,
      };
      if (distilledRepeat && seenIn.length) record.seenIn = seenIn;
      
      if (existing.origin.source === 'distilled' && source !== 'distilled') {
        record.origin = { ...existing.origin, source };
      }
      if (candidate.facet !== undefined) record.facet = candidate.facet;
      if (candidate.pinned === true) record.pinned = true;
      this.store.append([record]);
      return { status: 'merged', record };
    }

    const retired: MemoryRecord = { ...existing, status: 'superseded', updatedAt: now };
    const record = this.build(candidate, key, now, [existing.id]);
    this.store.append([retired, record]);
    return { status: 'replaced', record };
  }

  remove(id: string): boolean {
    this.assertOpen();
    if (this.store.isReadOnly) return false;
    const existing = this.store.all.find((record) => record.id === id);
    if (!existing) return false;
    this.store.remove(id);
    return true;
  }

  list(
    projectId: string,
    filter: { kind?: MemoryRecord['kind']; status?: MemoryRecord['status']; limit?: number; offset?: number } = {},
  ): { items: MemoryRecord[]; total: number } {
    this.assertOpen();
    const rows = this.store.all
      .filter(
        (record) =>
          record.projectId === projectId &&
          (!filter.kind || record.kind === filter.kind) &&
          (!filter.status || record.status === filter.status),
      )
      .sort(
        (a, b) =>
          b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
      );
    const offset = Math.max(0, filter.offset ?? 0);
    const limit = Math.min(500, Math.max(1, filter.limit ?? 50));
    return { items: rows.slice(offset, offset + limit), total: rows.length };
  }

  get(id: string): MemoryRecord | null {
    this.assertOpen();
    return this.store.all.find((record) => record.id === id) ?? null;
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        MemoryRecord,
        'title' | 'content' | 'tags' | 'confidence' | 'status' | 'expiresAt' | 'facet' | 'pinned'
      >
    >,
  ): MemoryRecord | null {
    this.assertOpen();
    if (this.store.isReadOnly) return null;
    const existing = this.get(id);
    if (!existing) return null;
    const next: MemoryRecord = {
      ...existing,
      ...patch,
      key:
        patch.title && patch.title !== existing.title
          ? memoryKey({ kind: existing.kind, title: patch.title })
          : existing.key,
      updatedAt: this.clock.now(),
    };
    this.store.append([next]);
    return next;
  }

  feedback(id: string, accepted: boolean): MemoryRecord | null {
    this.assertOpen();
    if (this.store.isReadOnly) return null;
    const existing = this.get(id);
    if (!existing) return null;
    const stats = {
      ...existing.stats,
      accepted: existing.stats.accepted + (accepted ? 1 : 0),
      rejected: existing.stats.rejected + (accepted ? 0 : 1),
    };
    const next: MemoryRecord = {
      ...existing,
      stats,
      confidence: accepted
        ? combineConfidence(existing.confidence, 0.6)
        : Math.max(0, existing.confidence - 0.2),
      
      status: !accepted && stats.rejected >= 2 ? 'archived' : existing.status,
      updatedAt: this.clock.now(),
    };
    this.store.append([next]);
    return next;
  }

  







  noteRetrievals(ids: readonly string[], sessionId: string): number {
    if (this.store.isReadOnly || !ids.length || !sessionId) return 0;
    const seen = this.retrievalSessions.get(sessionId) ?? new Set<string>();
    const now = this.clock.now();
    let written = 0;
    for (const id of ids) {
      if (seen.has(id)) continue;
      const existing = this.get(id);
      if (!existing || existing.status !== 'active') continue;
      seen.add(id);
      this.store.append([
        {
          ...existing,
          stats: {
            ...existing.stats,
            retrievals: existing.stats.retrievals + 1,
            lastRetrievedAt: now,
          },
          updatedAt: now,
        },
      ]);
      written += 1;
    }
    this.retrievalSessions.set(sessionId, seen);
    while (this.retrievalSessions.size > RETRIEVAL_SESSION_LIMIT) {
      const oldest = this.retrievalSessions.keys().next().value;
      if (oldest === undefined) break;
      this.retrievalSessions.delete(oldest);
    }
    return written;
  }

  stats(projectId: string): {
    total: number;
    byKind: Record<string, number>;
    active: number;
    archived: number;
    superseded: number;
    indexed: number;
  } {
    this.refreshIndex();
    const rows = this.store.all.filter((record) => record.projectId === projectId);
    const byKind: Record<string, number> = {};
    for (const record of rows) {
      byKind[record.kind] = (byKind[record.kind] ?? 0) + 1;
    }
    return {
      total: rows.length,
      byKind,
      active: rows.filter((record) => record.status === 'active').length,
      archived: rows.filter((record) => record.status === 'archived').length,
      superseded: rows.filter((record) => record.status === 'superseded').length,
      indexed: this.index?.records.length ?? 0,
    };
  }

  
  consolidate(projectId?: string): { before: number; after: number; segments: number } {
    this.assertOpen();
    const before = this.store.size;
    if (projectId) this.ensureCapacity(projectId, this.clock.now());
    const result = this.store.compact();
    return { before, after: result.after, segments: result.segments };
  }

  






  reclassifyLegacyPreferences(
    subjectId: string,
    options: { only?: readonly string[] } = {},
  ): {
    reclassified: number;
    duplicates: number;
    readOnly: boolean;
    ids: string[];
  } {
    this.assertOpen();
    this.store.reloadIfChanged();
    const plan = planLegacyPreferenceReclassification({
      records: this.store.all,
      subjectId,
      now: this.clock.now(),
    });
    if (this.store.isReadOnly) {
      return {
        reclassified: 0,
        duplicates: plan.duplicates.length,
        readOnly: true,
        ids: [],
      };
    }
    
    const selected = options.only
      ? plan.records.filter((record) => options.only!.includes(record.id))
      : plan.records;
    if (selected.length) this.store.append(selected);
    return {
      reclassified: selected.length,
      duplicates: plan.duplicates.length,
      readOnly: false,
      ids: selected.map((record) => record.id),
    };
  }

  

  search(query: MemoryQuery): MemoryHit[] {
    
    this.store.reloadIfChanged();
    this.refreshIndex();
    return rankBm25({
      index: this.index!,
      projectId: query.projectId,
      query: query.text,
      focusText: query.focusText,
      kinds: query.kinds,
      limit: query.limit ?? 20,
      now: query.now ?? this.clock.now(),
      ...(query.scope ? { scope: query.scope } : {}),
      ...(query.subjectId ? { subjectId: query.subjectId } : {}),
    });
  }

  





  profile(
    scope: MemoryScope,
    subjectId?: string,
    projectId?: string,
  ): ContextSection | null {
    this.assertOpen();
    this.store.reloadIfChanged();
    const records = this.store.all;
    const now = this.clock.now();
    const counter = this.counter;
    return scope === 'user'
      ? projectUserProfile({ records, subjectId, now, counter })
      : projectProjectBrief({ records, projectId, now, counter });
  }

  
  guards(projectId: string, subjectId?: string): ContextSection | null {
    this.assertOpen();
    this.store.reloadIfChanged();
    return projectGuards({
      records: this.store.all,
      projectId,
      subjectId,
      now: this.clock.now(),
      counter: this.counter,
    });
  }

  
  guardSpecs(projectId: string, subjectId?: string): GuardSpec[] {
    this.assertOpen();
    this.store.reloadIfChanged();
    return guardSpecs({
      records: this.store.all,
      projectId,
      subjectId,
      now: this.clock.now(),
    });
  }

  
  listCorrections(filter: CorrectionListFilter = {}): MemoryRecord[] {
    this.assertOpen();
    this.store.reloadIfChanged();
    const status = filter.status ?? 'active';
    const limit = Math.min(500, Math.max(1, filter.limit ?? 100));
    return this.store.all
      .filter((record) => record.kind === 'correction' && record.correction)
      .filter((record) => {
        if (filter.scope) {
          if (memoryScopeOf(record) !== filter.scope) return false;
          if (filter.scope === 'user') {
            return Boolean(filter.subjectId) && record.subjectId === filter.subjectId;
          }
          return filter.projectId ? record.projectId === filter.projectId : true;
        }
        return filter.projectId ? record.projectId === filter.projectId : true;
      })
      .filter((record) => status === 'any' || record.correction!.status === status)
      .sort(
        (a, b) =>
          b.correction!.lastOccurredAt.localeCompare(a.correction!.lastOccurredAt) ||
          a.id.localeCompare(b.id),
      )
      .slice(0, limit);
  }

  contribute(input: ContextContributionInput): InjectionPlanResult | null {
    this.store.reloadIfChanged();
    const now = this.clock.now();
    const records = this.store.all;
    const sections: ContextSection[] = [];

    
    if (input.subjectId) {
      const userProfile = projectUserProfile({
        records,
        subjectId: input.subjectId,
        now,
        counter: this.counter,
      });
      if (userProfile) sections.push(userProfile);
    }
    const brief = projectProjectBrief({
      records,
      projectId: input.projectId,
      now,
      counter: this.counter,
    });
    if (brief) sections.push(brief);
    const guards = projectGuards({
      records,
      projectId: input.projectId,
      subjectId: input.subjectId,
      now,
      counter: this.counter,
    });
    if (guards) sections.push(guards);

    if (!sections.length) return null;
    const ids = [...new Set(sections.flatMap((section) => section.ids))];
    
    this.noteRetrievals(ids, input.sessionId);
    const tokens = sections.reduce((sum, section) => sum + section.tokens, 0);
    return {
      content: sections.map((section) => section.content).join('\n\n'),
      includedIds: ids,
      tokens,
      sections,
    };
  }

  

  private build(
    candidate: MemoryWriteCandidate,
    key: string,
    now: string,
    supersedes: string[],
  ): MemoryRecord {
    const record: MemoryRecord = {
      schema: 1,
      id: `mem_${randomUUID()}`,
      projectId: candidate.projectId,
      kind: candidate.kind,
      title: candidate.title,
      content: candidate.content,
      tags: candidate.tags ?? [],
      confidence: candidate.confidence ?? 0.7,
      key,
      origin: {
        source: candidate.origin.source ?? 'agent',
        sessionId: candidate.origin.sessionId,
        runId: candidate.origin.runId,
        stepId: candidate.origin.stepId,
        toolCallId: candidate.origin.toolCallId,
      },
      supersedes,
      stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
      status: 'active',
      createdAt: now,
      updatedAt: now,
      expiresAt: null,
    };
    
    if (candidate.scope === 'user') record.scope = 'user';
    if (candidate.subjectId) record.subjectId = candidate.subjectId;
    if (candidate.facet) record.facet = candidate.facet;
    if (candidate.pinned === true) record.pinned = true;
    if (record.origin.source === 'distilled' && candidate.origin.sessionId) {
      record.seenIn = [candidate.origin.sessionId];
    }
    if (candidate.kind === 'correction') {
      record.correction = mergeCorrection(undefined, candidate.correction, now);
    }
    return record;
  }

  private mergeCorrectionRecord(
    existing: MemoryRecord,
    candidate: MemoryWriteCandidate,
    now: string,
  ): MemoryRecord {
    const record: MemoryRecord = {
      ...existing,
      
      content:
        candidate.content.length > existing.content.length
          ? candidate.content
          : existing.content,
      confidence: combineConfidence(existing.confidence, candidate.confidence ?? 0.7),
      tags: [...new Set([...existing.tags, ...(candidate.tags ?? [])])].slice(0, 8),
      correction: mergeCorrection(existing.correction, candidate.correction, now),
      updatedAt: now,
    };
    if (candidate.facet !== undefined) record.facet = candidate.facet;
    if (candidate.pinned === true) record.pinned = true;
    return record;
  }

  private ensureCapacity(projectId: string, now: string): void {
    const active = this.store.all.filter(
      (record) => record.projectId === projectId && record.status === 'active',
    );
    if (active.length < this.maxActivePerProject) return;
    const victims = evictionVictims(active, now, this.evictTo);
    if (!victims.length) return;
    this.store.append(
      victims.map((record) => ({ ...record, status: 'archived' as const, updatedAt: now })),
    );
    this.logger.warn(`memory evicted ${victims.length} records for ${projectId}`);
  }

  private refreshIndex(): void {
    if (this.index && this.indexRevision === this.store.revision) return;
    const startedAt = Date.now();
    this.index = buildMemoryIndex(this.store.all);
    this.indexRevision = this.store.revision;
    this.logger.warn(
      `memory index rebuilt in ${Date.now() - startedAt} ms over ${this.index.records.length} records`,
    );
  }

  private assertOpen(): void {
    if (!this.opened) throw new Error('memory service used before open()');
  }
}
