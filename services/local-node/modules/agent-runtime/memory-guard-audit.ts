import type {
  CorrectionInput,
  GuardSpec,
  MemoryRecord,
  MemoryScope,
  MemoryWriteCandidate,
  MemoryWriteResult,
} from '../../../../packages/memory/src/contracts.js';
import { guardMatchesAction, enforcementForOccurrences, stricterEnforcement } from './memory-guard-policy.js';
import { sessionHooks } from './session-hooks.js';
















export const MEMORY_GUARD_AUDIT_HOOK_ID = 'memory-guard-audit';

export interface GuardAuditAction {
  toolId: string;
  args: unknown;
}

export interface GuardAuditDeps {
  
  enabled: () => boolean;
  projectId: (sessionId: string) => string;
  subjectId?: () => string | null;
  guardSpecs: (
    projectId: string,
    subjectId?: string | null,
  ) => readonly GuardSpec[];
  
  record: (guardId: string) => MemoryRecord | null;
  
  runActions: (sessionId: string, runId: string) => readonly GuardAuditAction[];
  write: (
    candidate: MemoryWriteCandidate,
  ) => MemoryWriteResult | Promise<MemoryWriteResult>;
  logger?: { info: (message: string) => void };
}

export type GuardAuditStatus =
  | 'skipped'
  | 'inactive'
  | 'unchanged'
  | 'escalated'
  | 'failed';

export interface GuardAuditEscalation {
  guardId: string;
  occurrences: number;
  enforcement: string;
  matchedActions: number;
}

export interface GuardAuditOutcome {
  status: GuardAuditStatus;
  
  hits: number;
  escalations: GuardAuditEscalation[];
  reason?: string;
}

export interface MemoryGuardAudit {
  register(): void;
  unregister(): void;
  auditRun(sessionId: string, runId: string): Promise<GuardAuditOutcome>;
}

const AUDITED_RUNS_LIMIT = 200;

function scopeOf(record: MemoryRecord): MemoryScope {
  return record.scope === 'user' ? 'user' : 'project';
}








export function buildEscalationCandidate(
  record: MemoryRecord,
  spec: GuardSpec,
  evidence: { sessionId: string; runId: string },
): MemoryWriteCandidate | null {
  const detail = record.correction;
  if (!detail || detail.status !== 'active' || record.status !== 'active') {
    return null;
  }
  const occurrences = detail.occurrences + 1;
  const enforcement = stricterEnforcement(
    detail.enforcement,
    enforcementForOccurrences(occurrences),
  );
  const correction: CorrectionInput = {
    status: 'active',
    severity: detail.severity,
    cause: 'runtime',
    enforcement,
    ...(detail.remedy ? { remedy: detail.remedy } : {}),
    trigger: 'repeated',
    ...(detail.rootCause ? { rootCause: detail.rootCause } : {}),
    ...(detail.violatedRule ? { violatedRule: detail.violatedRule } : {}),
    ...(detail.expected ? { expected: detail.expected } : {}),
    ...(detail.did ? { did: detail.did } : {}),
    ...(detail.lesson ? { lesson: detail.lesson } : {}),
    ...(spec.rules?.length
      ? { guardRules: spec.rules }
      : detail.guardRules?.length
        ? { guardRules: detail.guardRules }
        : {}),
    evidence: {
      sessionId: evidence.sessionId,
      runId: evidence.runId,
      stepId: null,
      toolCallId: null,
    },
  };
  return {
    projectId: record.projectId,
    kind: 'correction',
    title: record.title,
    content: record.content,
    tags: record.tags,
    confidence: record.confidence,
    origin: {
      source: 'agent',
      sessionId: evidence.sessionId,
      runId: evidence.runId,
      stepId: null,
      toolCallId: null,
    },
    ...(scopeOf(record) === 'user'
      ? { scope: 'user' as const, subjectId: record.subjectId ?? 'local' }
      : {}),
    ...(record.facet ? { facet: record.facet } : {}),
    ...(record.pinned ? { pinned: true } : {}),
    correction,
  };
}

export function createMemoryGuardAudit(
  deps: GuardAuditDeps,
): MemoryGuardAudit {
  
  const audited = new Set<string>();

  const remember = (key: string): void => {
    audited.add(key);
    if (audited.size <= AUDITED_RUNS_LIMIT) return;
    const oldest = audited.values().next().value;
    if (oldest !== undefined) audited.delete(oldest);
  };

  return {
    register() {
      sessionHooks.register({
        id: MEMORY_GUARD_AUDIT_HOOK_ID,
        filter: { eventTypes: ['run:completed'] },
        handler: (event) => {
          if (event.type !== 'run:completed') return;
          if (!deps.enabled()) return;
          void this.auditRun(event.sessionId, event.runId).catch(() => {
          });
        },
      });
    },

    unregister() {
      sessionHooks.unregister(MEMORY_GUARD_AUDIT_HOOK_ID);
    },

    async auditRun(sessionId, runId) {
      if (!deps.enabled()) {
        return { status: 'inactive', hits: 0, escalations: [] };
      }
      const projectId = deps.projectId(sessionId);
      if (!projectId) {
        return { status: 'skipped', hits: 0, escalations: [], reason: 'project' };
      }
      const subjectId = deps.subjectId?.() ?? null;
      const specs = deps
        .guardSpecs(projectId, subjectId)
        .filter((spec) => (spec.rules?.length ?? 0) > 0);
      if (!specs.length) {
        return { status: 'skipped', hits: 0, escalations: [], reason: 'no-guards' };
      }
      const actions = deps.runActions(sessionId, runId);
      if (!actions.length) {
        return { status: 'skipped', hits: 0, escalations: [], reason: 'no-actions' };
      }

      const escalations: GuardAuditEscalation[] = [];
      let hits = 0;
      for (const spec of specs) {
        const matched = actions.filter((action) =>
          guardMatchesAction(spec, action),
        );
        if (!matched.length) continue;
        hits += 1;
        const runKey = `${runId}\u0000${spec.id}`;
        if (audited.has(runKey)) continue;
        const record = deps.record(spec.id);
        if (!record) continue;
        const candidate = buildEscalationCandidate(record, spec, {
          sessionId,
          runId,
        });
        if (!candidate) continue;
        remember(runKey);
        try {
          const written = await deps.write(candidate);
          if (written.status === 'rejected') continue;
          const detail = written.record.correction;
          escalations.push({
            guardId: spec.id,
            occurrences: detail?.occurrences ?? (record.correction?.occurrences ?? 0) + 1,
            enforcement: detail?.enforcement ?? 'advise',
            matchedActions: matched.length,
          });
        } catch {
          audited.delete(runKey);
        }
      }

      if (!escalations.length) {
        return { status: 'unchanged', hits, escalations };
      }
      deps.logger?.info(
        `[memory-guard-audit] escalated ${escalations.length} guard(s) after ${runId}: ${escalations
          .map((entry) => `${entry.guardId}:${entry.enforcement}/x${entry.occurrences}`)
          .join(', ')}`,
      );
      return { status: 'escalated', hits, escalations };
    },
  };
}


export function resetMemoryGuardAudit(): void {
  sessionHooks.unregister(MEMORY_GUARD_AUDIT_HOOK_ID);
}
