import type { CorrectionItem, GuardItem } from "../../../../packages/memory/src/http-contracts.js";
import { Hono } from 'hono';
import { backgroundRoutes } from './memory-background.js';
import * as z from 'zod/v4';
import {
  ensureMemoryRegistered,
  memoryFacade,
  memorySettingsView,
} from '../../composition/memory.js';
import type {
  ContextSection,
  GuardRule,
  GuardSpec,
  MemoryRecord,
  MemoryScope,
} from "../../../../packages/memory/src/contracts.js";
















const kind = z.enum([
  'pattern',
  'decision',
  'preference',
  'convention',
  'insight',
  'risk',
  'correction',
]);
const status = z.enum(['active', 'archived', 'superseded']);
const scope = z.enum(['project', 'user']);

const correctionStatus = z.enum(['active', 'exception', 'resolved', 'superseded', 'any']);

const listQuery = z.object({
  projectId: z.string().min(1),
  kind: kind.optional(),
  status: status.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});

const createBody = z.object({
  projectId: z.string().min(1),
  kind,
  title: z.string().trim().min(1).max(120),
  content: z.string().trim().min(1).max(2000),
  tags: z.array(z.string().trim().min(1).max(32)).max(8).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const patchBody = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    content: z.string().trim().min(1).max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(32)).max(8).optional(),
    confidence: z.number().min(0).max(1).optional(),
    status: status.optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    pinned: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'empty patch' });









const profileQuery = z
  .object({
    scope,
    projectId: z.string().min(1).optional(),
    subjectId: z.string().min(1).optional(),
  })
  .refine((value) => value.scope !== 'project' || Boolean(value.projectId), {
    message: 'projectId is required for scope=project',
  });

const guardsQuery = z.object({
  projectId: z.string().min(1),
  subjectId: z.string().min(1).optional(),
});

const correctionsQuery = z.object({
  projectId: z.string().min(1).optional(),
  scope: scope.optional(),
  subjectId: z.string().min(1).optional(),
  status: correctionStatus.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

function disabled() {
  return { enabled: false } as const;
}







function configuredSubjectId(): string {
  return memorySettingsView().memorySubjectId;
}


function scopeOf(record: MemoryRecord): MemoryScope {
  return record.scope === 'user' ? 'user' : 'project';
}

function guardRulesOf(rules: GuardRule[] | undefined): GuardRule[] {
  return (rules ?? []).map((rule) => ({
    ...(rule.tool ? { tool: rule.tool } : {}),
    ...(rule.pathGlob ? { pathGlob: rule.pathGlob } : {}),
    ...(rule.commandRegex ? { commandRegex: rule.commandRegex } : {}),
  }));
}













function correctionItemOf(record: MemoryRecord): CorrectionItem | null {
  const detail = record.correction;
  if (!detail) return null;
  return {
    id: record.id,
    projectId: record.projectId,
    scope: scopeOf(record),
    subjectId: record.subjectId ?? null,
    title: record.title,
    recordStatus: record.status,
    correction: {
      status: detail.status,
      severity: detail.severity,
      cause: detail.cause,
      enforcement: detail.enforcement,
      occurrences: detail.occurrences,
      firstOccurredAt: detail.firstOccurredAt,
      lastOccurredAt: detail.lastOccurredAt,
      trigger: detail.trigger ?? null,
      rootCause: detail.rootCause ?? null,
      guardRules: guardRulesOf(detail.guardRules),
      evidence: detail.evidence
        ? {
            sessionId: detail.evidence.sessionId,
            runId: detail.evidence.runId,
            stepId: detail.evidence.stepId,
          }
        : null,
    },
    origin: {
      source: record.origin.source,
      sessionId: record.origin.sessionId,
      runId: record.origin.runId,
      stepId: record.origin.stepId,
    },
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}



function guardItemOf(spec: GuardSpec): GuardItem {
  return {
    id: spec.id,
    statement: spec.statement,
    severity: spec.severity,
    enforcement: spec.enforcement,
    occurrences: spec.occurrences,
    lastOccurredAt: spec.lastOccurredAt,
    rules: guardRulesOf(spec.rules),
  };
}

export const memoryRoutes = new Hono();

memoryRoutes.route('/background', backgroundRoutes);

memoryRoutes.use('*', async (_c, next) => {
  await ensureMemoryRegistered();
  await next();
});

memoryRoutes.get('/', (c) => {
  const query = listQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: 'Invalid memory query' }, 400);
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  const { projectId, ...filter } = query.data;
  return c.json(facade.list(projectId, filter));
});

memoryRoutes.get('/stats', (c) => {
  const query = z
    .object({ projectId: z.string().min(1) })
    .safeParse(c.req.query());
  if (!query.success) return c.json({ error: 'Invalid memory query' }, 400);
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  return c.json({ mode: facade.mode, ...facade.stats(query.data.projectId) });
});







memoryRoutes.get('/profile', (c) => {
  const query = profileQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: 'Invalid memory query' }, 400);
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  if (!facade.profile) return c.json(disabled(), 404);
  const requested = query.data;
  const subject =
    requested.scope === 'user' ? requested.subjectId ?? configuredSubjectId() : requested.subjectId;
  const section: ContextSection | null =
    facade.profile(requested.scope, subject, requested.projectId) ?? null;
  return c.json({ enabled: true, scope: requested.scope, section });
});

memoryRoutes.get('/guards', (c) => {
  const query = guardsQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: 'Invalid memory query' }, 400);
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  if (!facade.guardSpecs) return c.json(disabled(), 404);
  const guards = facade
    .guardSpecs(query.data.projectId, query.data.subjectId ?? configuredSubjectId())
    .map(guardItemOf);
  return c.json({ enabled: true, guards });
});

memoryRoutes.get('/corrections', (c) => {
  const query = correctionsQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: 'Invalid memory query' }, 400);
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  if (!facade.corrections) return c.json(disabled(), 404);
  const filter = query.data;
  const subject =
    filter.scope === 'user' ? filter.subjectId ?? configuredSubjectId() : filter.subjectId;
  const items = facade
    .corrections({
      ...(filter.projectId ? { projectId: filter.projectId } : {}),
      ...(filter.scope ? { scope: filter.scope } : {}),
      ...(subject ? { subjectId: subject } : {}),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.limit ? { limit: filter.limit } : {}),
    })
    .map(correctionItemOf)
    .filter((item): item is CorrectionItem => item !== null);
  return c.json({ enabled: true, items });
});

memoryRoutes.get('/:id', (c) => {
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  const record = facade.get(c.req.param('id'));
  return record ? c.json(record) : c.json({ error: 'Not found' }, 404);
});

memoryRoutes.post('/', async (c) => {
  const body = createBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Invalid memory' }, 400);
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  if (!facade.create) return c.json({ error: 'memory is read-only' }, 403);
  const { projectId, ...rest } = body.data;
  const result = facade.create({
    projectId,
    ...rest,
    origin: {
      source: 'user',
      sessionId: null,
      runId: null,
      stepId: null,
      toolCallId: null,
    },
  });
  if (result.status === 'rejected') {
    return c.json({ status: 'rejected', reason: result.reason }, 422);
  }
  return c.json(result, 201);
});

memoryRoutes.patch('/:id', async (c) => {
  const body = patchBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Invalid memory patch' }, 400);
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  if (!facade.update) return c.json({ error: 'memory is read-only' }, 403);
  const updated = facade.update(c.req.param('id'), body.data);
  return updated ? c.json(updated) : c.json({ error: 'Not found' }, 404);
});

memoryRoutes.delete('/:id', (c) => {
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  if (!facade.remove) return c.json({ error: 'memory is read-only' }, 403);
  return facade.remove(c.req.param('id'))
    ? c.json({ ok: true })
    : c.json({ error: 'Not found' }, 404);
});

memoryRoutes.post('/:id/feedback', async (c) => {
  const body = z
    .object({ accepted: z.boolean() })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Invalid feedback' }, 400);
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  if (!facade.feedback) return c.json({ error: 'memory is read-only' }, 403);
  const updated = facade.feedback(c.req.param('id'), body.data.accepted);
  return updated ? c.json(updated) : c.json({ error: 'Not found' }, 404);
});

memoryRoutes.post('/consolidate', (c) => {
  const facade = memoryFacade();
  if (!facade) return c.json(disabled(), 404);
  if (!facade.consolidate) return c.json({ error: 'memory is read-only' }, 403);
  const projectId = c.req.query('projectId');
  return c.json(facade.consolidate(projectId || undefined));
});










function settle(action: 'exception' | 'resolve'): void {
  memoryRoutes.post(`/:id/${action}`, (c) => {
    const facade = memoryFacade();
    if (!facade) return c.json(disabled(), 404);
    if (facade.mode !== 'full') return c.json({ error: 'memory is read-only' }, 403);
    const settleCorrection = facade[action];
    if (!settleCorrection) return c.json(disabled(), 404);
    const record = settleCorrection(c.req.param('id'));
    const item = record ? correctionItemOf(record) : null;
    return item ? c.json({ enabled: true, item }) : c.json({ error: 'Not found' }, 404);
  });
}

settle('exception');
settle('resolve');
