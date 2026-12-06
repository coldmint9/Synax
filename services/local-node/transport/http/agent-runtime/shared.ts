import { Hono } from "hono";
import type { Context } from "hono";
import type { BlankEnv } from "hono/types";
import { createHash } from "node:crypto";
import * as z from "zod/v4";
import { profileService, toHttpError } from "../../../modules/agent-runtime/index.js";
import { AgentValidationError } from "../../../modules/agent-runtime/runtime-errors.js";
import { projectSessionState, markRevisionedHistory } from "../../../modules/agent-runtime/session-projection.js";
import { runtimeHistory } from "../../../modules/agent-runtime/sidecar/runtime-history.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";

const routes = new Hono();

export const authoritativeEditRequestId = (sessionId: string, requestId: string) =>
  `history_${createHash("sha256").update(`${sessionId}:${requestId}`).digest("hex")}`;
export const AGENT_RUNTIME_HEARTBEAT_MS = 10000;
export async function readJson(c: Context) {
  try {
    return { ok: true as const, data: await c.req.json() };
  } catch {
    return { ok: false as const, error: "Invalid JSON body" };
  }
}
export function validationError(c: Context, error: z.ZodError) {
  return c.json({ error: "Validation failed", details: error.flatten() }, 400);
}
type RuntimeHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export function runtimeRoute<P extends string>(
  router: Hono,
  method: RuntimeHttpMethod,
  path: P,
  handle: (c: Context<BlankEnv, P>) => Response | Promise<Response>,
) {
  router.on(method, path, async (c) => {
    try {
      return await handle(c);
    } catch (error) {
      return runtimeError(c, error);
    }
  });
}

export function runtimeBodyRoute<P extends string, T>(
  router: Hono,
  method: RuntimeHttpMethod,
  path: P,
  schema: z.ZodType<T>,
  handle: (c: Context<BlankEnv, P>, data: T) => Response | Promise<Response>,
) {
  router.on(method, path, async (c) => {
    const body = await readJson(c);
    if (!body.ok) return c.json({ error: body.error }, 400);
    const parsed = schema.safeParse(body.data);
    if (!parsed.success) return validationError(c, parsed.error);
    try {
      return await handle(c, parsed.data);
    } catch (error) {
      return runtimeError(c, error);
    }
  });
}

export function runtimeError(c: Context, error: unknown) {
  const mapped = toHttpError(error);
  return c.json(
    mapped.body,
    mapped.status as 400 | 401 | 403 | 404 | 409 | 500,
  );
}



export { isUnconfirmedStop } from "../../../modules/agent-runtime/runtime-errors.js";
export async function withAuthoritativeSessionPayload(
  sessionId: string,
  snapshot: Awaited<ReturnType<typeof runtimeSessionControl.uiSnapshotAuthoritative>>,
) {
  const session = markRevisionedHistory(
    projectSessionState(snapshot.session as never),
  );
  const [workItems, contextItems] = await Promise.all([
    runtimeHistory.listHistoryObjects(sessionId, "list_work"),
    runtimeHistory.listHistoryObjects(sessionId, "list_contexts"),
  ]);
  const activeWorkId =
    typeof session.sessionMetadata?.activeWorkId === "string"
      ? session.sessionMetadata.activeWorkId
      : undefined;
  const work =
    (
      workItems as Array<{
        id?: unknown;
        sessionId?: unknown;
        updatedAt?: unknown;
      }>
    )
      .filter(
        (item) =>
          item.sessionId === sessionId &&
          (!activeWorkId || item.id === activeWorkId),
      )
      .sort((a, b) =>
        String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")),
      )[0] ?? null;
  const context = session.contextSnapshotId
    ? ((
        contextItems as Array<{
          id?: unknown;
          sessionId?: unknown;
        }>
      ).find(
        (item) =>
          item.id === session.contextSnapshotId && item.sessionId === sessionId,
      ) ?? null)
    : null;
  return {
    session,
    profile: profileService.getForSession(session),
    work,
    context,
  };
}
const STEP_METADATA_WIRE_OMISSIONS = [
  "$.protocol",
  "$.usage",
  "$.contextMemorySegment",
  "$.reasoningParts",
  "$.providerMetadata",
  "$.toolCallProviderMetadata",
  "$.runtimeReminder",
] as const;
export function projectRunStepForWire<
  T extends {
    metadata: Record<string, unknown> | null;
  },
>(step: T): T {
  if (!step.metadata) return step;
  let omitted = false;
  const metadata: Record<string, unknown> = { ...step.metadata };
  for (const key of STEP_METADATA_WIRE_OMISSIONS) {
    const name = key.slice(2);
    if (name in metadata) {
      delete metadata[name];
      omitted = true;
    }
  }
  return omitted ? { ...step, metadata } : step;
}

const OUTPUT_CONTENT_TOOL_IDS = new Set([
  "webSearch",
  
  "file.read",
  "file_read",
  "file.glob",
  "file_glob",
  "file.search",
  "file_search",
  "grep.search",
  "grep_search",
  "rg",
]);

export function projectToolCallForWire<
  T extends {
    toolId: string;
    outputRef?: unknown;
  },
>(toolCall: T): T {
  if (OUTPUT_CONTENT_TOOL_IDS.has(toolCall.toolId) || toolCall.outputRef === undefined)
    return toolCall;
  const { outputRef: _omitted, ...rest } = toolCall;
  return rest as T;
}
export async function readControl(c: Context) {
  try {
    const text = await c.req.text();
    return z
      .object({
        runId: z.string().min(1).optional(),
        




        includeAgents: z.boolean().optional(),
      })
      .parse(text ? JSON.parse(text) : {});
  } catch {
    throw new AgentValidationError("Invalid control request.");
  }
}

export const sharedRoutes = routes;
