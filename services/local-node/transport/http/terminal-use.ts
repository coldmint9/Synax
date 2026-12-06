import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  runWithExecutionContext,
  type RuntimeExecutionContext,
} from "../../infrastructure/runtime/execution-context.js";
import {
  TerminalUseError,
  toTerminalUseError,
} from "../../modules/terminal-use/errors.js";
import {
  MAX_COMMAND_CHARS,
  MAX_READ_LINES,
  RUN_TIMEOUT_LIMITS,
  WAIT_TIMEOUT_MAX_MS,
  type TerminalUseCaller,
  type TerminalUseService,
} from "../../modules/terminal-use/session-service.js";






export interface TerminalUseRouteDependencies {
  service: TerminalUseService;
  
  callerForSession(sessionId: string): Promise<TerminalUseCaller | null>;
}

export const TERMINAL_USE_SESSION_HEADER = "X-Synax-MCP-Session";

type Variables = { terminalUseCaller: TerminalUseCaller | null };
type Routes = Hono<{ Variables: Variables }>;

const execution = z.object({
  sessionId: z.string().min(1).max(256),
  runId: z.string().min(1).max(256),
  epoch: z.string().min(1).max(256),
  hostId: z.string().min(1).max(256),
});
const envValue = z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/), z.string().max(4096));





const callerFields = {
  sessionId: z.string().min(1).max(256).optional(),
  projectId: z.string().min(1).max(256).optional(),
};
const openBody = z.object({
  sessionId: z.string().min(1).max(256).optional(),
  projectId: z.string().min(1).max(256).optional(),
  rootId: z.string().min(1).max(256).optional(),
  transport: z.enum(["local-shell", "program", "container", "wsl", "ssh", "service"]),
  target: z.string().max(512).optional(),
  argv: z.array(z.string().max(4096)).max(64).optional(),
  cwd: z.string().min(1).max(4096).optional(),
  env: envValue.optional(),
  title: z.string().max(120).optional(),
  execution: execution.optional(),
});
const readBody = z.object({
  ...callerFields,
  cursor: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(MAX_READ_LINES).optional(),
});
const writeBody = z.object({
  ...callerFields,
  data: z.string().min(1),
  secretSlot: z.string().max(64).optional(),
  requestId: z.string().regex(/^[\w:-]{8,128}$/).optional(),
  execution: execution.optional(),
});
const runBody = z.object({
  ...callerFields,
  command: z.string().min(1).max(MAX_COMMAND_CHARS),
  timeoutMs: z.number().int().min(RUN_TIMEOUT_LIMITS.min).max(RUN_TIMEOUT_LIMITS.max).optional(),
  expect: z
    .object({
      pattern: z.string().min(1).max(500).optional(),
      idleMs: z.number().int().min(0).max(WAIT_TIMEOUT_MAX_MS).optional(),
    })
    .refine((value) => value.pattern !== undefined || value.idleMs !== undefined, "expect needs pattern or idleMs")
    .optional(),
  secretSlot: z.string().max(64).optional(),
  execution: execution.optional(),
});
const waitBody = z.object({
  ...callerFields,
  until: z.union([
    z.object({ idleMs: z.number().int().min(0).max(WAIT_TIMEOUT_MAX_MS) }).strict(),
    z.object({ pattern: z.string().min(1).max(500) }).strict(),
    z.object({ exit: z.literal(true) }).strict(),
  ]),
  timeoutMs: z.number().int().min(0).max(WAIT_TIMEOUT_MAX_MS).optional(),
});
const resizeBody = z.object({ ...callerFields, cols: z.number().int().min(2).max(500), rows: z.number().int().min(1).max(300) });
const leaseBody = z.object({ ...callerFields, action: z.enum(["take", "release"]) });
const secretBody = z.object({ ...callerFields, kind: z.enum(["password", "passphrase", "otp"]), label: z.string().max(120).optional() });





const answerBody = z.object({
  ...callerFields,
  formId: z.string().min(1).max(256),
  ivB64: z.string().min(1).max(4096),
  ctB64: z.string().min(1).max(256 * 1024),
  clientPublicKeyB64: z.string().min(1).max(4096),
  answers: z.unknown().optional(),
});
const closeBody = z.object({ ...callerFields, destroySlots: z.boolean().optional() });

const emptyBody = z.object({ execution: execution.optional() });

function issue(message: string, details?: unknown): TerminalUseError {
  return new TerminalUseError("INVALID_INPUT", message, 400, details);
}


async function bodyOf<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown = {};
  try {
    raw = await c.req.json();
  } catch {
    raw = {};
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    throw issue(
      parsed.error.issues.map((item) => `${item.path.join(".") || "body"}: ${item.message}`).join("; "),
      { issues: parsed.error.issues },
    );
  const caller = c.get("terminalUseCaller");
  const record = (raw ?? {}) as Record<string, unknown>;
  if (caller) {
    if (record.sessionId !== undefined && record.sessionId !== caller.sessionId)
      throw new TerminalUseError("CALLER_MISMATCH", "The request body names another session than the caller.", 403, {
        reason: "session-mismatch",
      });
    if (record.projectId !== undefined && record.projectId !== caller.projectId)
      throw new TerminalUseError("CALLER_MISMATCH", "The request body names another project than the caller.", 403, {
        reason: "project-mismatch",
      });
  }
  return parsed.data;
}


function callerFor(c: Context, named: Record<string, unknown> = {}): TerminalUseCaller {
  const resolved = c.get("terminalUseCaller");
  if (resolved) return resolved;
  const text = (key: string) => (typeof named[key] === "string" ? (named[key] as string) : undefined);
  const projectId = text("projectId");
  if (!projectId) throw issue("projectId is required when no X-Synax-MCP-Session header is present.");
  return { sessionId: text("sessionId") ?? null, projectId, rootId: text("rootId"), workDir: text("cwd") };
}


function executionOf(body: { execution?: RuntimeExecutionContext }, caller: TerminalUseCaller): RuntimeExecutionContext | undefined {
  const value = body.execution;
  if (value && (value.sessionId !== caller.sessionId || value.hostId !== process.env.SYNAX_RUNTIME_HOST_ID))
    throw new TerminalUseError("EXECUTION_SUPERSEDED", "Execution lease does not belong to this runtime.", 409);
  return value;
}


function queryProject(c: Context): string | undefined {
  const projectId = c.req.query("projectId") || undefined;
  const caller = c.get("terminalUseCaller");
  if (caller && projectId !== undefined && projectId !== caller.projectId)
    throw new TerminalUseError("CALLER_MISMATCH", "The request names another project than the caller.", 403, {
      reason: "project-mismatch",
    });
  return projectId;
}

export function createTerminalUseRoutes(deps: TerminalUseRouteDependencies): Routes {
  const routes = new Hono<{ Variables: Variables }>();
  routes.use("*", async (c, next) => {
    const header = c.req.header(TERMINAL_USE_SESSION_HEADER);
    if (header === undefined) {
      c.set("terminalUseCaller", null);
      return next();
    }
    const caller = header && header.length <= 256 ? await deps.callerForSession(header) : null;
    if (!caller)
      return c.json(
        { code: "MCP_SESSION_REQUIRED", error: "Call this API from a valid Synax session (X-Synax-MCP-Session)." },
        403,
      );
    c.set("terminalUseCaller", caller);
    return next();
  });
  routes.onError((error, c) => {
    const mapped = toTerminalUseError(error);
    return c.json(
      { code: mapped.code, error: mapped.message, ...(mapped.details !== undefined ? { details: mapped.details } : {}) },
      mapped.status,
    );
  });

  routes.post("/sessions", async (c) => {
    const body = await bodyOf(c, openBody);
    const caller = callerFor(c, body);
    const { execution: _execution, sessionId, ...input } = body;
    return c.json(
      await runWithExecutionContext(executionOf(body, caller), () =>
        deps.service.open({ ...caller, sessionId: sessionId ?? caller.sessionId }, input),
      ),
    );
  });
  routes.get("/sessions", async (c) => {
    const caller = callerFor(c, { projectId: queryProject(c) });
    return c.json({ sessions: await deps.service.list(caller) });
  });
  routes.get("/sessions/:id", async (c) => {
    const caller = callerFor(c, { projectId: queryProject(c) });
    return c.json(await deps.service.info(caller, c.req.param("id")));
  });
  routes.post("/sessions/:id/read", async (c) => {
    const body = await bodyOf(c, readBody);
    return c.json(await deps.service.read(callerFor(c, body), c.req.param("id"), body));
  });
  routes.post("/sessions/:id/write", async (c) => {
    const body = await bodyOf(c, writeBody);
    const caller = callerFor(c, body);
    const { execution: _execution, ...input } = body;
    executionOf(body, caller);
    return c.json(await deps.service.write(caller, c.req.param("id"), input));
  });
  routes.post("/sessions/:id/run", async (c) => {
    const body = await bodyOf(c, runBody);
    const caller = callerFor(c, body);
    const { execution: _execution, ...input } = body;
    
    return c.json(
      await runWithExecutionContext(executionOf(body, caller), () =>
        deps.service.run(caller, c.req.param("id"), { ...input, signal: c.req.raw.signal }),
      ),
    );
  });
  routes.post("/sessions/:id/wait", async (c) => {
    const body = await bodyOf(c, waitBody);
    
    return c.json(
      await deps.service.wait(callerFor(c, body), c.req.param("id"), { ...body, signal: c.req.raw.signal }),
    );
  });
  routes.post("/sessions/:id/resize", async (c) => {
    const body = await bodyOf(c, resizeBody);
    return c.json(await deps.service.resize(callerFor(c, body), c.req.param("id"), body.cols, body.rows));
  });
  routes.post("/sessions/:id/interrupt", async (c) => {
    const body = await bodyOf(c, emptyBody);
    const caller = callerFor(c, body);
    executionOf(body, caller);
    return c.json(await deps.service.interrupt(caller, c.req.param("id")));
  });
  routes.post("/sessions/:id/close", async (c) => {
    const body = await bodyOf(c, closeBody);
    return c.json(await deps.service.close(callerFor(c, body), c.req.param("id")));
  });
  routes.post("/sessions/:id/secret", async (c) => {
    const body = await bodyOf(c, secretBody);
    return c.json(deps.service.secret(callerFor(c, body), c.req.param("id"), body));
  });
  routes.post("/sessions/:id/secret/answer", async (c) => {
    const body = await bodyOf(c, answerBody);
    return c.json(deps.service.answer(callerFor(c, body), c.req.param("id"), body));
  });
  routes.post("/sessions/:id/lease", async (c) => {
    const body = await bodyOf(c, leaseBody);
    return c.json(await deps.service.lease(callerFor(c, body), c.req.param("id"), body.action));
  });
  return routes;
}
