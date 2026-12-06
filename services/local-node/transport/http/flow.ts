

































import { peerReceipt } from "../../modules/flow/peer-history.js";
import { memberCapabilitiesSchema } from "../../../../packages/contracts/flow-member-update.js";
import { Hono, type Context } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import { z } from "zod";
import {
  FLOW_MEMBER_MODES,
  FLOW_MEMBER_SHAPES,
  FLOW_MESSAGE_MAX_ATTACHMENTS,
  FLOW_STREAM_EVENTS,
  type FlowPeerReceipt,
  flowLiveKey,
  normalizeFlowChannelKind,
  type FlowChannel,
  type FlowErrorBody,
  type FlowEvent,
  type FlowLiveEvent,
  type FlowMemberBoard,
} from "../../../../packages/contracts/flow.js";
import { FlowAgentToolError } from "../../modules/flow/member-agent-service.js";
import { FlowVoiceError } from "../../modules/flow/member-voice.js";
import { FlowHandoffError } from "../../modules/flow/handoff-service.js";
import type { FlowChannelService } from "../../modules/flow/channel-service.js";
import { FlowMemberDirectoryService } from "../../modules/flow/member-directory-service.js";
import { FlowLedgerError, type FlowOrchestrator, type FlowSignals } from "../../modules/flow/flow-ports.js";
import { BoundedEventWriter } from "../../modules/realtime/bounded-event-writer.js";
import { observationLifetime } from "../../infrastructure/runtime/observation-lifetime.js";



export interface FlowStreamOptions {
  
  maxBacklog: number;
  
  pageSize: number;
  pingMs: number;
  
  bufferEvents: number;
  bufferBytes: number;
  
  summaryDelayMs: number;
  




  pollMs: number;
}

export const DEFAULT_FLOW_STREAM_OPTIONS: FlowStreamOptions = {
  maxBacklog: 1000,
  pageSize: 200,
  pingMs: 25_000,
  bufferEvents: 256,
  bufferBytes: 1024 * 1024,
  summaryDelayMs: 50,
  pollMs: 1500,
};

const RESET_GRACE_MS = 1000;

export interface FlowRouteDeps {
  service: () => FlowChannelService;
  signals: () => FlowSignals;
  orchestrator: () => FlowOrchestrator | null;
  
  directory?: () => FlowMemberDirectoryService;
  stream?: Partial<FlowStreamOptions>;
  
  memberAgent?: () => FlowMemberAgentRoutes | null;
}


export interface FlowMemberAgentRoutes {
  workspaceDir: (projectId: string | undefined) => string | null;
  setScheduleEnabled: (directId: string, source: string, key: string, enabled: boolean) => Promise<Extract<FlowLiveEvent, { type: "live.schedules" }>>;
  board: (channelId: string, agentId: string) => Promise<FlowMemberBoard>;
  handleTool: (request: { sessionId: string; runId: string | null; toolId: string; args: Record<string, unknown> }) => Promise<Record<string, unknown>>;
}


export type FlowResetReason = "cursor_too_old" | "cursor_ahead" | "backlog" | "slow_reader";



type FlowErrorCode = FlowErrorBody["code"];

export class FlowHttpError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413 | 500 | 503,
    readonly code: FlowErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const ERROR_STATUS: Record<FlowErrorCode, 400 | 403 | 404 | 409 | 413 | 503> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  REVISION_CONFLICT: 409,
  FORBIDDEN: 403,
  PAYLOAD_TOO_LARGE: 413,
  UNAVAILABLE: 503,
};

function toHttpError(error: unknown): FlowHttpError {
  if (error instanceof FlowHttpError) return error;
  if (error instanceof FlowLedgerError) {
    const code: FlowErrorCode = error.code === "VERSION_CONFLICT" ? "REVISION_CONFLICT" : error.code;
    return new FlowHttpError(ERROR_STATUS[code], code, error.message);
  }
  if (error instanceof FlowVoiceError || error instanceof FlowAgentToolError || error instanceof FlowHandoffError) {
    const code: FlowErrorCode = error.code === "NOT_FOUND" ? "NOT_FOUND" : error.code === "FORBIDDEN" || error.code === "IDENTITY" ? "FORBIDDEN" : "VALIDATION";
    return new FlowHttpError(ERROR_STATUS[code], code, error.message);
  }
  
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code in ERROR_STATUS) {
    const known = code as FlowErrorCode;
    return new FlowHttpError(ERROR_STATUS[known], known, (error as Error).message || known);
  }
  return new FlowHttpError(500, "UNAVAILABLE", "Flow request failed.");
}

function errorResponse(c: Context, error: unknown): Response {
  const http = toHttpError(error);
  const body: FlowErrorBody = { error: http.message, code: http.code };
  return c.json(body, http.status);
}



const ID_PATTERN = /^[a-zA-Z0-9_.:-]{1,256}$/;
const idSchema = z.string().regex(ID_PATTERN);
const clientIdSchema = z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/);
const nameSchema = z.string().trim().min(1).max(80);
const memberCapSchema = z.number().int().min(1).max(64);
export const FLOW_MESSAGE_MAX_CHARS = 16_000;
const MAX_BODY_BYTES = 256 * 1024;


const memberConfigShape = {
  name: z.string().trim().min(1).max(40),
  capabilities: memberCapabilitiesSchema.optional(),
  role: z.string().trim().max(32),
  hue: z.number().int().min(0).max(359),
  shape: z.enum(FLOW_MEMBER_SHAPES as typeof FLOW_MEMBER_SHAPES & [string, ...string[]]).optional(),
  profileId: z.string().trim().min(1).max(64).optional(),
  model: z.string().trim().min(1).max(256).optional(),
  reasoningEffort: z.string().trim().min(1).max(32).optional(),
  instructions: z.string().max(8_000).optional(),
  skillIds: z.array(z.string().min(1).max(128)).max(20).optional(),
  mcpServerIds: z.array(z.string().min(1).max(128)).max(32).optional(),
  permissionTier: z.enum(["unrestricted", "auto"]).optional(),
  mode: z.enum(FLOW_MEMBER_MODES as typeof FLOW_MEMBER_MODES & [string, ...string[]]).optional(),
} as const;

const charterSchema = z.string().max(2_000);

const memberSchema = z.object({ agentId: idSchema, ...memberConfigShape }).strict();
const upsertMemberBody = z.object(memberConfigShape).strict();
const patchMemberBody = upsertMemberBody.partial().extend({
  clear: z.array(upsertMemberBody.omit({ name: true, role: true, hue: true }).keyof()).optional(),
});
const joinMemberBody = z.object({ agentId: idSchema }).strict();


const messageOptionsSchema = z
  .object({
    mentionAgentIds: z.array(idSchema).max(50).optional(),
    skillIds: z.array(z.string().min(1).max(128)).max(20).optional(),
    mcpServerIds: z.array(z.string().min(1).max(128)).max(32).optional(),
    model: z.string().trim().min(1).max(256).optional(),
    reasoningEffort: z.string().trim().min(1).max(32).optional(),
  })
  .strict();


const settingsSchema = z
  .object({
    guardrails: z.record(z.enum(["scope", "push", "history", "secret", "mass", "network"]), z.boolean()).optional(),
    snapshot: z.boolean().optional(),
    worktree: z.boolean().optional(),
    elastic: z.boolean().optional(),
    concurrency: z.number().int().min(1).max(16).optional(),
    hop: z.number().int().min(1).max(12).optional(),
    budget: z.number().int().min(1).max(60).optional(),
    routerModel: z.string().max(256).optional(),
  })
  .strict();

const projectIdSchema = z.string().trim().min(1).max(256);

const createMemberBody = z
  
  
  .object({ config: z.object(memberConfigShape).strict(), projectId: projectIdSchema.optional() })
  .strict();

const openDirectBody = z.object({ projectId: projectIdSchema.optional() }).strict();

const createChannelBody = z
  .object({
    
    kind: z.enum(["container", "group", "direct"]),
    name: nameSchema,
    
    projectId: projectIdSchema,
    memberCap: memberCapSchema.optional(),
    charter: charterSchema.optional(),
    settings: settingsSchema.optional(),
    members: z.array(memberSchema).max(64).optional(),
  })
  .strict();

const attachmentSchema = z
  .object({
    projectId: projectIdSchema.optional(),
    assetId: z.string().regex(/^asset_[a-f0-9]{32}$/),
    name: z.string().trim().min(1).max(255),
    mediaType: z.string().trim().min(1).max(128),
    size: z.number().int().min(0),
  })
  .strict();

const postMessageBody = z
  .object({
    clientMessageId: clientIdSchema,
    text: z.string().max(FLOW_MESSAGE_MAX_CHARS),
    
    projectId: projectIdSchema.optional(),
    attachments: z.array(attachmentSchema).min(1).max(FLOW_MESSAGE_MAX_ATTACHMENTS).optional(),
    replyToThreadId: idSchema.optional(),
    options: messageOptionsSchema.optional(),
  })
  .strict()
  .refine((body) => body.text.trim().length > 0 || (body.attachments?.length ?? 0) > 0, {
    message: "A message needs text or an attachment.",
    path: ["text"],
  });

const cardActionBody = z
  .object({
    action: z.enum(["allow", "deny", "pick", "answer", "skip", "approve", "retry", "merge"]),
    option: z.number().int().min(0).max(64).optional(),
    
    answers: z
      .record(
        z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
        
        z.union([z.string().max(8000), z.array(z.string().max(8000)).max(20), z.number().finite(), z.boolean()]),
      )
      .optional(),
    expectedRevision: z.number().int().min(0),
    actionId: clientIdSchema,
  })
  .strict()
  .refine((body) => (body.action === "pick") === (body.option !== undefined), {
    message: "option is required for pick and only for pick.",
  })
  .refine((body) => body.action === "answer" || body.answers === undefined, {
    message: "answers is only accepted for answer.",
  });

const threadControlBody = z
  .object({ control: z.enum(["pause", "resume", "stop"]), actionId: clientIdSchema })
  .strict();

const readBody = z.object({ seq: z.number().int().min(0) }).strict();

const patchChannelBody = z
  .object({
    name: nameSchema.optional(),
    memberCap: memberCapSchema.optional(),
    charter: charterSchema.optional(),
    settings: settingsSchema.optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.name !== undefined ||
      body.memberCap !== undefined ||
      body.charter !== undefined ||
      body.settings !== undefined,
    { message: "Nothing to change." },
  );

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) throw new FlowHttpError(413, "VALIDATION", "Request body too large.");
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new FlowHttpError(400, "VALIDATION", "Request body must be JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
    throw new FlowHttpError(400, "VALIDATION", `${where}${issue?.message ?? "Invalid request body."}`);
  }
  return parsed.data;
}

function param(c: Context, name: string): string {
  const value = c.req.param(name);
  if (!value || !ID_PATTERN.test(value)) throw new FlowHttpError(400, "VALIDATION", `Invalid ${name}.`);
  return value;
}

function projectIdValue(value: string | undefined, required: true): string;
function projectIdValue(value: string | undefined, required: false): string | undefined;
function projectIdValue(value: string | undefined, required: boolean): string | undefined {
  if (value === undefined || value === "") {
    if (required) throw new FlowHttpError(400, "VALIDATION", "projectId required.");
    return undefined;
  }
  if (value.length > 256) throw new FlowHttpError(400, "VALIDATION", "Invalid projectId.");
  return value;
}

function nonNegativeInt(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value === "") return undefined;
  if (!/^\d{1,15}$/.test(value)) throw new FlowHttpError(400, "VALIDATION", `Invalid ${name}.`);
  return Number(value);
}





function requireOrchestrator(deps: FlowRouteDeps): FlowOrchestrator {
  const orchestrator = deps.orchestrator();
  if (!orchestrator) throw new FlowHttpError(503, "UNAVAILABLE", "Flow orchestration is not running.");
  return orchestrator;
}



export function createFlowRoutes(deps: FlowRouteDeps): Hono {
  const options: FlowStreamOptions = { ...DEFAULT_FLOW_STREAM_OPTIONS, ...deps.stream };
  const fallbackDirectory = new FlowMemberDirectoryService({ channels: deps.service });
  const directory = deps.directory ?? (() => fallbackDirectory);
  const routes = new Hono();
  const route = (method: string, path: string, fn: (c: Context) => Promise<Response>) => {
    routes.on(method, path, async (c) => {
      try {
        return await fn(c);
      } catch (error) {
        return errorResponse(c, error);
      }
    });
  };
  const channelRoute = (method: string, path: string, fn: (c: Context, channel: FlowChannel, service: FlowChannelService) => Promise<Response>) =>
    route(method, path, async (c) => {
      const service = deps.service();
      return fn(c, await service.channel(param(c, "id")), service);
    });

  route("GET", "/channels", async (c) => {
    const projectId = projectIdValue(c.req.query("projectId"), false);
    return c.json({ channels: await deps.service().channelSummaries(projectId) });
  });

  route("POST", "/channels", async (c) => {
    const request = await body(c, createChannelBody);

    return c.json(await directory().createChannel({ ...request, kind: normalizeFlowChannelKind(request.kind) }), 201);
  });

  route("GET", "/members", async (c) => c.json({ members: await directory().list() }));

  route("POST", "/members", async (c) => {
    const request = await body(c, createMemberBody);
    return c.json(await directory().create(request), 201);
  });

  route("PUT", "/members/:agentId", async (c) => {
    const agentId = param(c, "agentId");
    const config = await body(c, upsertMemberBody);
    return c.json(await directory().update(agentId, config));
  });

  route("PATCH", "/members/:agentId", async (c) => {
    const { clear = [], ...fields } = await body(c, patchMemberBody);
    const changes = { ...fields, ...Object.fromEntries(clear.map(key => [key, undefined])) };
    return c.json(await directory().patch(param(c, "agentId"), changes));
  });

  route("DELETE", "/members/:agentId", async (c) => c.json(await directory().remove(param(c, "agentId"))));

  route("POST", "/members/:agentId/direct", async (c) => {
    const agentId = param(c, "agentId");
    const request = await body(c, openDirectBody);
    return c.json(await directory().openDirect(agentId, request.projectId ?? ""));
  });

  channelRoute("PATCH", "/channels/:id", async (c, channel, service) => {
    const patch = await body(c, patchChannelBody);
    return c.json(await service.patchChannel(channel.id, patch));
  });

  channelRoute("DELETE", "/channels/:id", async (c, channel, service) => {

    const force = c.req.query("force") === "1";
    if (force) await deps.orchestrator()?.discardChannelWork(channel.id);
    return c.json(await service.deleteChannel(channel.id, { force }));
  });

  channelRoute("POST", "/channels/:id/clear-history", async (c, channel, service) => {
    requireOrchestrator(deps);
    return c.json(await service.clearHistory(channel.id));
  });

  channelRoute("GET", "/channels/:id/members", async (c, channel, service) => {
    return c.json({ members: await service.members(channel.id) });
  });

  channelRoute("POST", "/channels/:id/members", async (c, channel) => {
    const request = await body(c, joinMemberBody);
    return c.json(await directory().join(channel.id, request.agentId));
  });

  channelRoute("PUT", "/channels/:id/members/:agentId", async (c, channel) => {
    const agentId = param(c, "agentId");
    const config = await body(c, upsertMemberBody);
    return c.json(await directory().put(channel.id, agentId, config));
  });

  channelRoute("DELETE", "/channels/:id/members/:agentId", async (c, channel, service) => {
    return c.json(await service.removeMember(channel.id, param(c, "agentId")));
  });

  channelRoute("GET", "/channels/:id/peer-history", async (c, channel, service) => {
    const peer = c.req.query("peer");
    const before = c.req.query("before");
    if (peer !== undefined && !ID_PATTERN.test(peer)) throw new FlowHttpError(400, "VALIDATION", "Invalid peer.");
    if (before !== undefined && before.length > 320) throw new FlowHttpError(400, "VALIDATION", "Invalid peer history cursor.");
    return c.json(await service.peerHistory.page(channel.id, peer, before));
  });

  channelRoute("GET", "/channels/:id/snapshot", async (c, channel, service) => {
    return c.json(await service.snapshot(channel.id));
  });

  channelRoute("POST", "/channels/:id/welcome", async (c, channel, service) => {
    await service.welcomeDirect(channel.id);
    return c.json({ ok: true });
  });

  channelRoute("GET", "/channels/:id/events", async (c, channel, service) => {
    const before = nonNegativeInt(c.req.query("before"), "before");
    const limit = nonNegativeInt(c.req.query("limit"), "limit");
    if (limit !== undefined && (limit < 1 || limit > 200))
      throw new FlowHttpError(400, "VALIDATION", "limit must be 1-200.");
    return c.json(await service.history(channel.id, { before, limit }));
  });

  channelRoute("POST", "/channels/:id/messages", async (c, channel, service) => {
    const request = await body(c, postMessageBody);
    const result = await service.postMessage(channel.id, request);
    return c.json(result, result.duplicate ? 200 : 201);
  });

  channelRoute("POST", "/channels/:id/cards/:cardId/actions", async (c, channel, service) => {
    const cardId = param(c, "cardId");
    const request = await body(c, cardActionBody);
    const orchestrator = requireOrchestrator(deps);
    if (!(await service.card(channel.id, cardId)))
      throw new FlowHttpError(404, "NOT_FOUND", `Card ${cardId} not found in channel.`);
    return c.json(await orchestrator.handleCardAction(channel.id, cardId, request));
  });

  channelRoute("POST", "/channels/:id/read", async (c, channel, service) => {
    const { seq } = await body(c, readBody);
    return c.json(await service.markRead(channel.id, seq));
  });

  route("GET", "/threads/:id", async (c) => {
    const threadId = param(c, "id");
    const resultRunId = c.req.query("resultRunId");
    if (resultRunId !== undefined && !ID_PATTERN.test(resultRunId))
      throw new FlowHttpError(400, "VALIDATION", "Invalid resultRunId.");
    const orchestrator = requireOrchestrator(deps);
    const detail = await orchestrator.threadDetail(threadId, resultRunId);
    await deps.service().channel(detail.thread.channelId);
    return c.json(detail);
  });

  route("POST", "/threads/:id/control", async (c) => {
    const threadId = param(c, "id");
    const request = await body(c, threadControlBody);
    const orchestrator = requireOrchestrator(deps);

    const current = await orchestrator.threadDetail(threadId);
    await deps.service().channel(current.thread.channelId);
    return c.json(await orchestrator.controlThread(threadId, request));
  });

  channelRoute("GET", "/channels/:id/stream", async (c, channel, service) => {
    const cursor =
      nonNegativeInt(c.req.header("last-event-id")?.trim(), "last-event-id") ??
      nonNegativeInt(c.req.query("cursor"), "cursor") ??
      channel.headSeq;
    return streamSSE(c, (stream) =>
      channelStream({ c, stream, service, signals: deps.signals(), channel, cursor, options }),
    );
  });

  route("GET", "/stream", async (c) => {
    const projectId = projectIdValue(c.req.query("projectId"), false);
    const service = deps.service();
    return streamSSE(c, (stream) => projectStream({ c, stream, service, signals: deps.signals(), projectId, options }));
  });

  const memberAgent = (): FlowMemberAgentRoutes => {
    const value = deps.memberAgent?.();
    if (!value) throw new FlowHttpError(503, "UNAVAILABLE", "Member agents are not running.");
    return value;
  };
  const agentToolBody = z.object({
    sessionId: idSchema,
    runId: idSchema.nullable(),
    toolId: z.string().regex(/^(flow|thread|peer)\.[a-z.]{2,40}$/),
    args: z.record(z.string(), z.unknown()),
  }).strict();

  route("PATCH", "/channels/:id/schedules/:source/:key", async (c) => {
    const { enabled } = await body(c, z.object({ enabled: z.boolean() }).strict());
    return c.json(await memberAgent().setScheduleEnabled(param(c, "id"), param(c, "source"), param(c, "key"), enabled));
  });

  channelRoute("GET", "/channels/:id/members/:agentId/board", async (c, channel) => {
    return c.json(await memberAgent().board(channel.id, param(c, "agentId")));
  });

  route("POST", "/agent-tools", async (c) => {
    const request = await body(c, agentToolBody);
    return c.json({ result: await memberAgent().handleTool(request) });
  });

  return routes;
}



interface ChannelStreamInput {
  c: Context;
  stream: SSEStreamingApi;
  service: FlowChannelService;
  signals: FlowSignals;
  channel: FlowChannel;
  cursor: number;
  options: FlowStreamOptions;
}









async function channelStream(input: ChannelStreamInput): Promise<void> {
  const { c, stream, service, signals, channel, options } = input;
  const lifetime = observationLifetime(c.req.raw.signal, stream);
  let delivered = input.cursor;
  let hinted: FlowEvent[] = [];
  let needRead = true;
  let pumping = false;
  let again = false;
  let resetSent = false;

  const reset = (reason: FlowResetReason, headSeq: number) => {
    if (resetSent || lifetime.signal.aborted) return;
    resetSent = true;
    live.dispose();
    hinted = [];
    const force = setTimeout(lifetime.stop, RESET_GRACE_MS);
    void stream
      .writeSSE({ event: FLOW_STREAM_EVENTS.reset, data: JSON.stringify({ reason, headSeq }) })
      .catch(() => {})
      .finally(() => {
        clearTimeout(force);
        lifetime.stop();
      });
  };
  const live = new BoundedEventWriter(
    (event) => stream.writeSSE(event),
    () => reset("slow_reader", delivered),
    options.bufferBytes,
    options.bufferEvents,
  );
  const writeEvent = (event: FlowEvent) =>
    stream.writeSSE({ event: FLOW_STREAM_EVENTS.event, data: JSON.stringify(event), id: String(event.seq) });
  const active = () => !lifetime.signal.aborted && !resetSent;

  const pump = async (): Promise<void> => {
    if (pumping) {
      again = true;
      return;
    }
    pumping = true;
    try {
      do {
        again = false;
        while (active()) {
          hinted = hinted.filter((e) => e.seq > delivered);
          if (hinted.length > options.maxBacklog) return reset("backlog", hinted[hinted.length - 1].seq);
          if (!needRead && hinted.length && hinted[0].seq === delivered + 1) {
            const batch = hinted;
            hinted = [];
            for (const event of batch) {
              if (!active()) return;
              if (event.seq !== delivered + 1) {
                needRead = true;
                break;
              }
              await writeEvent(event);
              delivered = event.seq;
            }
            continue;
          }
          if (!needRead && !hinted.length) break;
          
          needRead = false;
          const page = await service.readAfter(channel.id, delivered, options.pageSize);
          if (delivered > page.headSeq) return reset("cursor_ahead", page.headSeq);
          if (page.headSeq - delivered > options.maxBacklog) return reset("backlog", page.headSeq);
          if (delivered + 1 < page.floorSeq) return reset("cursor_too_old", page.headSeq);
          const first = page.events[0];
          if (first && first.seq > delivered + 1) return reset("cursor_too_old", page.headSeq);
          if (!first && page.headSeq > delivered) return reset("cursor_too_old", page.headSeq);
          for (const event of page.events) {
            if (!active()) return;
            await writeEvent(event);
            delivered = event.seq;
          }
          if (delivered < page.headSeq) needRead = true;
        }
      } while (again && active());
    } catch {
      if (!lifetime.signal.aborted) lifetime.stop();
    } finally {
      pumping = false;
    }
  };

  const [contact] = channel.kind === "direct" ? await service.members(channel.id) : [];
  const ownedPoolIds = new Set<string>();
  let poolReplay: Array<() => void> | undefined = [];
  const sendLive = (event: FlowLiveEvent) => live.push({ event: FLOW_STREAM_EVENTS.live, data: JSON.stringify(event) }, flowLiveKey(event));
  const poolChange = (apply: () => void) => {
    if (!poolReplay) apply();
    else if (poolReplay.length < options.bufferEvents) poolReplay.push(apply);
    else reset("slow_reader", delivered);
  };
  let peerReplay: FlowPeerReceipt[] | undefined = [];
  const sendReceipt = (row: FlowPeerReceipt) =>
    live.push({ event: FLOW_STREAM_EVENTS.peerReceipt, data: JSON.stringify(row) }, `peer:${row.channelId}:${row.seq}`);
  
  const offAppend = signals.onAppend((signal) => {
    if (!active()) return;
    if (signal.channelId !== channel.id) {
      if (!contact) return;
      for (const event of signal.events) {
        if (event.type === "thread.created" || event.type === "thread.updated") {
          const thread = event.payload.thread;
          poolChange(() => {
            if (thread.ownerAgentId === contact.agentId) {
              ownedPoolIds.add(thread.id);
              sendLive({ type: "live.pool-item", channelId: channel.id, threadId: thread.id, thread });
            } else if (ownedPoolIds.delete(thread.id)) {
              sendLive({ type: "live.pool-item", channelId: channel.id, threadId: thread.id, thread: null });
            }
          });
        }
        const receipt = peerReceipt(event);
        if (!receipt || (receipt.from !== contact.agentId && receipt.to !== contact.agentId)) continue;
        if (!peerReplay) sendReceipt(receipt);
        else if (peerReplay.length >= options.bufferEvents) return reset("slow_reader", delivered);
        else peerReplay.push(receipt);
      }
      return;
    }
    hinted.push(...signal.events);
    if (hinted.length > options.maxBacklog) {
      reset("backlog", signal.events[signal.events.length - 1]?.seq ?? delivered);
      return;
    }
    void pump();
  });
  const offLive = signals.onLive((event: FlowLiveEvent) => {
    if (event.channelId !== channel.id || !active()) return;
    if (contact && event.type === "live.schedules") poolChange(() => sendLive(event));
    else sendLive(event);
  });
  const heartbeat = setInterval(() => {
    if (active()) live.push({ event: FLOW_STREAM_EVENTS.ping, data: String(Date.now()) }, "ping");
  }, options.pingMs);
  
  const poll = setInterval(() => {
    if (!active()) return;
    needRead = true;
    void pump();
  }, options.pollMs);
  try {
    if (lifetime.signal.aborted) return;
    void pump();
    if (contact) {
      
      
      const replayPeers = async () => {
        const page = await service.peerHistory.page(channel.id);
        if (active()) {
          live.push({ event: FLOW_STREAM_EVENTS.peerHistory, data: JSON.stringify(page) }, "peer-history");
          for (const row of peerReplay ?? []) sendReceipt(row);
        }
        peerReplay = undefined;
      };
      const replayPool = async () => {
        const pool = await service.memberPool(channel.id, contact);
        if (active()) {
          pool.threads.forEach((thread) => ownedPoolIds.add(thread.id));
          sendLive(pool);
          for (const change of poolReplay ?? []) change();
        }
        poolReplay = undefined;
      };
      await Promise.race([Promise.all([replayPeers(), replayPool()]), lifetime.ended]);
    }
    await lifetime.ended;
  } finally {
    clearInterval(heartbeat);
    clearInterval(poll);
    offAppend();
    offLive();
    live.dispose();
    lifetime.dispose();
  }
}



interface ProjectStreamInput {
  c: Context;
  stream: SSEStreamingApi;
  service: FlowChannelService;
  signals: FlowSignals;
  
  projectId?: string;
  options: FlowStreamOptions;
}


async function projectStream(input: ProjectStreamInput): Promise<void> {
  const { c, stream, service, projectId, options } = input;
  const lifetime = observationLifetime(c.req.raw.signal, stream);
  let resetSent = false;
  const writer = new BoundedEventWriter(
    (event) => stream.writeSSE(event),
    () => {
      if (resetSent) return;
      resetSent = true;
      void stream
        .writeSSE({ event: FLOW_STREAM_EVENTS.reset, data: JSON.stringify({ reason: "slow_reader" }) })
        .catch(() => {})
        .finally(lifetime.stop);
    },
    options.bufferBytes,
    options.bufferEvents,
  );
  let offBotWork: (() => void) | undefined;
  let directoryChanged = false;
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = async () => {
    timer = undefined;
    if (directoryChanged) {
      directoryChanged = false;
      writer.push({ event: FLOW_STREAM_EVENTS.directoryChanged, data: "{}" }, "directory");
    }
    const ids = [...pending];
    pending.clear();
    for (const channelId of ids) {
      if (lifetime.signal.aborted || resetSent) return;
      try {
        const summary = await service.summary(channelId);
        writer.push({ event: FLOW_STREAM_EVENTS.summary, data: JSON.stringify(summary) }, `summary:${channelId}`);
      } catch {
        
      }
    }
  };
  const offDirectory = input.signals.onDirectoryChange((changedProjectId) => {
    if (projectId !== undefined && projectId !== changedProjectId) return;
    if (lifetime.signal.aborted) return;
    directoryChanged = true;
    timer ??= setTimeout(() => void flush(), options.summaryDelayMs);
  });
  const offChange = service.onSummaryChange((change) => {
    if (projectId !== undefined && change.projectId !== projectId) return;
    if (lifetime.signal.aborted) return;
    pending.add(change.channelId);
    timer ??= setTimeout(() => void flush(), options.summaryDelayMs);
  });
  const heartbeat = setInterval(() => {
    if (!lifetime.signal.aborted) writer.push({ event: FLOW_STREAM_EVENTS.ping, data: String(Date.now()) }, "ping");
  }, options.pingMs);
  try {
    if (lifetime.signal.aborted) return;
    for (const summary of await service.channelSummaries(projectId))
      writer.push({ event: FLOW_STREAM_EVENTS.summary, data: JSON.stringify(summary) }, `summary:${summary.channelId}`);
    if (projectId === undefined && !lifetime.signal.aborted && !resetSent) {
      offBotWork = await service.observeBotWork(
        (agentId, busy) => writer.push({
          event: FLOW_STREAM_EVENTS.botWorkChanged, data: JSON.stringify({ agentId, busy }),
        }, `bot-work:${agentId}`),
        (agentIds) => writer.push({
          event: FLOW_STREAM_EVENTS.botWorkSnapshot, data: JSON.stringify(agentIds),
        }, "bot-work-snapshot"),
      );
    }
    await lifetime.ended;
  } catch {
    lifetime.stop();
  } finally {
    offBotWork?.();
    if (timer) clearTimeout(timer);
    clearInterval(heartbeat);
    offDirectory();
    offChange();
    writer.dispose();
    lifetime.dispose();
  }
}
