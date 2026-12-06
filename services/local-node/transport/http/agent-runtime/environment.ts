import { Hono } from "hono";
import * as z from "zod/v4";
import type { AgentSession, ToolCallRecord } from "../../../modules/agent-runtime/contracts.js";
import { getSessionEnvironmentFile, getSessionEnvironmentFileMedia, getSessionInputSourceContentFromRecord, openSessionFileInSystemTerminal, renameSessionEnvironmentFile, saveSessionEnvironmentFile, sessionEnvironmentFileEntry, trashSessionEnvironmentFile } from "../../../modules/agent-runtime/session-environment.js";
import { getSessionEnvironmentOutputs, getSessionEnvironmentRoots, getSessionEnvironmentSubagents } from "../../../modules/agent-runtime/session-environment-cards.js";
import { projectSessionState } from "../../../modules/agent-runtime/session-projection.js";
import { runtimeHistory } from "../../../modules/agent-runtime/sidecar/runtime-history.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { bindSessionWorktree } from "../../../modules/agent-runtime/session-worktree-binding.js";
import { GitWorkspaceError } from "../../../modules/git-workspaces.js";
import { runtimeError, runtimeRoute } from "./shared.js";

const routes = new Hono();

routes.post('/sessions/:sessionId/workspace/binding', async (c) => {
  const parsed = z.object({ rootId: z.string().min(1), path: z.string().min(1), expectedPath: z.string().min(1) }).strict()
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid workspace binding.' }, 400);
  try { return c.json(await bindSessionWorktree(c.req.param('sessionId'), parsed.data)); }
  catch (error) {
    if (error instanceof GitWorkspaceError) return c.json({ error: error.message }, error.status as 400 | 404 | 409 | 500 | 503);
    return runtimeError(c, error);
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/environment/roots", async (c) => {
  const sessionId = c.req.param("sessionId");
  return c.json(
    await getSessionEnvironmentRoots(sessionId, async () => {
      const snapshot = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
      return {
        session: projectSessionState(snapshot.session as never) as AgentSession,
      };
    }),
  );
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/environment/subagents", async (c) => {
  const sessionId = c.req.param("sessionId");
  return c.json(
    await getSessionEnvironmentSubagents(sessionId, async () => {


      const { session, children } = await runtimeSessionControl.sessionChildren(sessionId);
      return {
        session: projectSessionState(session as never) as AgentSession,
        children,
      };
    }),
  );
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/environment/outputs", async (c) => {
  const sessionId = c.req.param("sessionId");
  return c.json(
    await getSessionEnvironmentOutputs(sessionId, async () => {
      const [snapshot, tools] = await Promise.all([
        runtimeSessionControl.uiSnapshotAuthoritative(sessionId),
        runtimeHistory.listHistoryObjects(sessionId, "list_tool_calls"),
      ]);
      return {
        session: projectSessionState(snapshot.session as never) as AgentSession,
        toolCalls: tools as ToolCallRecord[],
      };
    }),
  );
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/environment/input-source/:toolCallId", async (c) => {
  {
    const sessionId = c.req.param("sessionId");
    const calls = await runtimeHistory.listHistoryObjects(
      sessionId,
      "list_tool_calls",
    );
    const call = (
      calls as Array<{
        id?: unknown;
      }>
    ).find((item) => item.id === c.req.param("toolCallId"));
    if (!call) return c.json({ error: "Input source not found." }, 404);
    return c.json(
      getSessionInputSourceContentFromRecord(call as ToolCallRecord),
    );
  }
});
routes.put("/sessions/:sessionId/environment/file", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z
    .object({
      path: z.string().min(1),
      content: z.string(),
      rootId: z.string().min(1).optional(),
      expectedWorkspacePath: z.string().min(1).max(4096).optional(),
    })
    .safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid file payload" }, 400);
  try {
    return c.json(
      await saveSessionEnvironmentFile(
        c.req.param("sessionId"),
        parsed.data.path,
        parsed.data.content,
        parsed.data.rootId,
        parsed.data.expectedWorkspacePath,
      ),
    );
  } catch (error) {
    return runtimeError(c, error);
  }
});
routes.post(
  "/sessions/:sessionId/environment/file/system-terminal",
  async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z
      .object({
        path: z.string().min(1).max(1024),
        rootId: z.string().min(1).optional(),
      })
      .safeParse(body);
    if (!parsed.success) return c.json({ error: "Invalid file payload" }, 400);
    try {
      await openSessionFileInSystemTerminal(
        c.req.param("sessionId"),
        parsed.data.path,
        parsed.data.rootId,
      );
      return c.json({ ok: true });
    } catch (error) {
      return runtimeError(c, error);
    }
  },
);
routes.post(
  "/sessions/:sessionId/environment/file/trash",
  async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z
      .object({
        path: z.string().min(1).max(1024),
        rootId: z.string().min(1).optional(),
      })
      .safeParse(body);
    if (!parsed.success) return c.json({ error: "Invalid trash payload" }, 400);
    try {
      return c.json(
        await trashSessionEnvironmentFile(
          c.req.param("sessionId"),
          parsed.data.path,
          parsed.data.rootId,
        ),
      );
    } catch (error) {
      return runtimeError(c, error);
    }
  },
);
routes.post(
  "/sessions/:sessionId/environment/file/rename",
  async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z
      .object({
        path: z.string().min(1).max(1024),
        newName: z.string().min(1).max(255),
        rootId: z.string().min(1).optional(),
      })
      .safeParse(body);
    if (!parsed.success)
      return c.json({ error: "Invalid rename payload" }, 400);
    try {
      return c.json(
        await renameSessionEnvironmentFile(
          c.req.param("sessionId"),
          parsed.data.path,
          parsed.data.newName,
          parsed.data.rootId,
        ),
      );
    } catch (error) {
      return runtimeError(c, error);
    }
  },
);
routes.get(
  "/sessions/:sessionId/environment/file/media",
  async (c) => {
    const filePath = c.req.query("path");
    if (!filePath) return c.json({ error: "Missing path" }, 400);
    try {
      const result = await getSessionEnvironmentFileMedia(
        c.req.param("sessionId"),
        filePath,
        c.req.query("rootId"),
      );
      c.header("Content-Type", result.mediaType);
      c.header("Content-Length", String(result.bytes.length));
      c.header("Cache-Control", "no-store");
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Content-Security-Policy", "default-src 'none'; sandbox");
      c.header(
        "Content-Disposition",
        `inline; filename*=UTF-8''${encodeURIComponent(result.path.split("/").pop() ?? "preview")}`,
      );
      return c.body(new Uint8Array(result.bytes));
    } catch (error) {
      return runtimeError(c, error);
    }
  },
);







routes.get(
  "/sessions/:sessionId/environment/file/exists",
  async (c) => {
    const filePath = c.req.query("path");
    if (!filePath) return c.json({ error: "Missing path" }, 400);
    try {
      return c.json(
        await sessionEnvironmentFileEntry(
          c.req.param("sessionId"),
          filePath,
          c.req.query("rootId"),
        ),
      );
    } catch (error) {
      return runtimeError(c, error);
    }
  },
);
routes.get("/sessions/:sessionId/environment/file", async (c) => {
  const filePath = c.req.query("path");
  const kind = c.req.query("kind") === "input" ? "input" : "diff";
  if (!filePath) return c.json({ error: "Missing path" }, 400);
  try {
    return c.json(
      await getSessionEnvironmentFile(
        c.req.param("sessionId"),
        filePath,
        kind,
        c.req.query("rootId"),
      ),
    );
  } catch (error) {
    return runtimeError(c, error);
  }
});

export const environmentRoutes = routes;
