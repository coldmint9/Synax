import { Hono } from "hono";
import * as z from "zod/v4";
import { resolveRegisteredProjectWorkDir } from "../../modules/agent-runtime/tools/workspace.js";
import {
  isWorkspaceRootUnavailable,
  searchWorkspaceText,
} from "../../modules/workspace-search/file-text-search.js";
import { searchWorkspaceNames } from "../../modules/workspace-search/workspace-name-search.js";









export const workspaceSearchRoutes = new Hono();

const searchQuery = z.object({
  projectId: z.string().min(1).max(128),
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  
  mode: z.enum(["text", "name"]).default("text"),
});

workspaceSearchRoutes.get("/:projectId/search/files", async (c) => {
  const parsed = searchQuery.safeParse({
    projectId: c.req.param("projectId"),
    ...Object.fromEntries(new URL(c.req.url).searchParams),
  });
  if (!parsed.success)
    return c.json(
      {
        error:
          "q is required (1-200 characters) and limit must be between 1 and 50.",
      },
      400,
    );
  const { projectId, q, limit, mode } = parsed.data;
  try {
    const root = resolveRegisteredProjectWorkDir(projectId);
    const result = mode === "name"
      ? await searchWorkspaceNames({
          root,
          query: q,
          limit,
          signal: c.req.raw.signal,
        })
      : await searchWorkspaceText({
          root,
          query: q,
          limit,
          signal: c.req.raw.signal,
        });
    return c.json({ query: q, mode, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    
    return c.json(
      { error: message },
      isWorkspaceRootUnavailable(error) ? 404 : 500,
    );
  }
});
