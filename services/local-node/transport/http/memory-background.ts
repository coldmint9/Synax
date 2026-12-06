import { Hono } from 'hono';
import * as z from 'zod/v4';
import { flowBackgroundChangeSchema } from '../../../../packages/contracts/flow-background.js';
import { BackgroundError, type BackgroundService } from '../../../../packages/memory/src/background-contracts.js';
import { getFlowBackground } from '../../composition/flow-background.js';

const review = z.strictObject({ decision: z.enum(['approve', 'reject']) });
const listing = z.strictObject({
  query: z.string().trim().max(128).optional(),
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(40).default(40),
});


const localUser = 'local';
const statusByCode = { invalid: 400, not_found: 404, conflict: 409, limit: 422, read_only: 403 } as const;

export const backgroundRoutes = new Hono<{ Variables: { background: BackgroundService } }>();

backgroundRoutes.onError((error, c) => {
  if (error instanceof BackgroundError) return c.json({ code: error.code, error: error.message }, statusByCode[error.code]);
  throw error;
});

backgroundRoutes.use('*', async (c, next) => {
  const background = await getFlowBackground();
  if (!background) return c.json({ enabled: false }, 404);
  c.set('background', background);
  await next();
});

backgroundRoutes.get('/:projectId', async (c) => {
  const input = listing.safeParse(c.req.query());
  if (!input.success) return c.json({ error: 'Invalid background query' }, 400);
  return c.json(await c.var.background.list(c.req.param('projectId'), input.data));
});

backgroundRoutes.get('/:projectId/entries/:entryId', async (c) => {
  const entry = await c.var.background.read(c.req.param('projectId'), c.req.param('entryId'));
  return entry ? c.json({ entry }) : c.json({ error: 'Background entry not found' }, 404);
});

backgroundRoutes.get('/:projectId/pending', async (c) => {
  return c.json({ items: await c.var.background.pending(c.req.param('projectId')) });
});

backgroundRoutes.post('/:projectId/changes', async (c) => {
  const input = flowBackgroundChangeSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: 'Invalid background change' }, 400);
  const entry = await c.var.background.apply(c.req.param('projectId'), input.data, localUser);
  return c.json({ entry });
});

backgroundRoutes.post('/:projectId/proposals/:proposalId/review', async (c) => {
  const input = review.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: 'Invalid review decision' }, 400);
  const proposal = await c.var.background.review(c.req.param('projectId'), c.req.param('proposalId'), input.data.decision, localUser);
  return c.json({ proposal });
});
