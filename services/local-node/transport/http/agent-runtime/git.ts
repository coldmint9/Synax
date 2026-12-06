import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import * as z from "zod/v4";
import { prepareCommitMessageGeneration, streamSessionCommitMessage } from "../../../modules/agent-runtime/session-commit-message-stream.js";
import { getWorkspaceGitChanges } from "../../../modules/agent-runtime/workspace-git-changes.js";
import { createSessionGitBranch, listSessionGitBranches, listSessionGitRemoteRefs, setSessionGitBranchUpstream, mergeSessionGitBranch, previewSessionGitSync, pullSessionGitBranch, switchSessionGitBranch } from "../../../modules/agent-runtime/session-git-branches.js";
import { commitSessionWorkspace, listSessionWorkspaceCommits, MAX_COMMIT_MESSAGE_LEN, pushSessionWorkspace } from "../../../modules/agent-runtime/session-git-commit.js";
import { restoreSessionFile } from "../../../modules/agent-runtime/session-git-files.js";
import { readJson, runtimeError, validationError, runtimeRoute, runtimeBodyRoute } from "./shared.js";

const routes = new Hono();









runtimeRoute(routes, "GET", "/projects/:projectId/git-changes", async (c) => {
  const changes = await getWorkspaceGitChanges({
    projectId: c.req.param("projectId"),
    sessionId: c.req.query("sessionId") || undefined,
    clientRevision: c.req.query("revision") || undefined,
  });
  c.header("Cache-Control", "no-store");
  return c.json(changes);
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/git/branches", async (c) => {
  return c.json(
    await listSessionGitBranches(
      c.req.param("sessionId"),
      c.req.query("rootId"),
    ),
  );
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/git/branches/remotes", async (c) => {
  return c.json(
    await listSessionGitRemoteRefs(
      c.req.param("sessionId"),
      c.req.query("rootId"),
    ),
  );
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/git/sync/preview", async (c) => {
  return c.json(
    await previewSessionGitSync(
      c.req.param("sessionId"),
      c.req.query("rootId"),
    ),
  );
});
const pullBranchSchema = z.object({
  rootId: z.string().min(1).optional(),
  expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/i).optional(),
  strategy: z.enum(["ff-only", "merge"]).optional(),
});
runtimeBodyRoute(routes, "POST", "/sessions/:sessionId/git/pull", pullBranchSchema, async (c, data) => {
  return c.json(
    await pullSessionGitBranch(
      c.req.param("sessionId"),
      data.rootId,
      data,
    ),
  );
});
const switchBranchSchema = z.object({
  branch: z.string().min(1).max(1024),
  rootId: z.string().min(1).optional(),
  transferChanges: z.boolean().optional(),
  
  remote: z.boolean().optional(),
});
runtimeBodyRoute(routes, "POST", "/sessions/:sessionId/git/branches/switch", switchBranchSchema, async (c, data) => {
  return c.json(
    await switchSessionGitBranch(
      c.req.param("sessionId"),
      data.branch,
      data.rootId,
      data.transferChanges ?? false,
      data.remote ?? false,
    ),
  );
});
const linkUpstreamSchema = z.object({
  branch: z.string().min(1).max(1024),
  
  upstream: z.string().min(1).max(1024),
  rootId: z.string().min(1).optional(),
});
runtimeBodyRoute(routes, "POST", "/sessions/:sessionId/git/branches/upstream", linkUpstreamSchema, async (c, data) => {
  return c.json(
    await setSessionGitBranchUpstream(
      c.req.param("sessionId"),
      data.branch,
      data.upstream,
      data.rootId,
    ),
  );
});
const createBranchSchema = switchBranchSchema.extend({
  
  startPoint: z.string().min(1).max(1024).optional(),
});
runtimeBodyRoute(routes, "POST", "/sessions/:sessionId/git/branches/create", createBranchSchema, async (c, data) => {
  return c.json(
    await createSessionGitBranch(
      c.req.param("sessionId"),
      data.branch,
      data.rootId,
      data.startPoint,
    ),
  );
});
runtimeBodyRoute(routes, "POST", "/sessions/:sessionId/git/branches/merge", switchBranchSchema, async (c, data) => {
  return c.json(
    await mergeSessionGitBranch(
      c.req.param("sessionId"),
      data.branch,
      data.rootId,
    ),
  );
});
const commitMessageStreamSchema = z.object({
  rootId: z.string().min(1).optional(),
  branch: z.string().min(1).max(1024).optional(),
  includeUntracked: z.boolean().optional(),
  model: z.string().trim().min(1).max(256),
  locale: z.enum(["zh", "en"]).optional(),
});
routes.post(
  "/sessions/:sessionId/git/commit-message/stream",
  async (c) => {
    const body = await readJson(c);
    if (!body.ok) return c.json({ error: body.error }, 400);
    const parsed = commitMessageStreamSchema.safeParse(body.data ?? {});
    if (!parsed.success) return validationError(c, parsed.error);
    let prepared: Awaited<ReturnType<typeof prepareCommitMessageGeneration>>;
    try {
      prepared = await prepareCommitMessageGeneration(
        c.req.param("sessionId"),
        parsed.data,
      );
    } catch (error) {
      return runtimeError(c, error);
    }
    return streamSSE(c, async (stream) => {
      try {
        for await (const event of streamSessionCommitMessage(
          prepared,
          c.req.raw.signal,
        )) {
          await stream.writeSSE({ data: JSON.stringify(event) });
        }
      } catch (error) {
        if (!c.req.raw.signal.aborted) {
          const message =
            error instanceof Error ? error.message : String(error);
          await stream
            .writeSSE({
              data: JSON.stringify({ type: "error", error: message }),
            })
            .catch(() => {});
        }
      } finally {
        if (!c.req.raw.signal.aborted)
          await stream.writeSSE({ data: "[DONE]" }).catch(() => {});
      }
    });
  },
);
const commitSessionWorkspaceSchema = z.object({
  rootId: z.string().min(1).optional(),
  branchName: z.string().min(1).max(1024).optional(),
  
  message: z.string().trim().min(1).max(MAX_COMMIT_MESSAGE_LEN),
  
  push: z.boolean().optional(),
  
  includeUntracked: z.boolean().optional(),
});
routes.post("/sessions/:sessionId/git/commit", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = commitSessionWorkspaceSchema.safeParse(body.data ?? {});
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    return c.json(
      await commitSessionWorkspace(c.req.param("sessionId"), parsed.data),
    );
  } catch (error) {
    return runtimeError(c, error);
  }
});
routes.post("/sessions/:sessionId/git/push", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = z
    .object({
      rootId: z.string().min(1).optional(),
      expectedHeadSha: z.string().regex(/^[0-9a-f]{40,64}$/).optional(),
      expectedBranch: z.string().min(1).optional(),
      expectedUpstream: z.string().min(1).optional(),
    })
    .safeParse(body.data ?? {});
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    return c.json(
      await pushSessionWorkspace(c.req.param("sessionId"), parsed.data),
    );
  } catch (error) {
    return runtimeError(c, error);
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/git/commits-to-push", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json(
    await listSessionWorkspaceCommits(c.req.param("sessionId"), {
      rootId: c.req.query("rootId") || undefined,
    }),
  );
});
const restoreSessionFileSchema = z.object({
  rootId: z.string().min(1).optional(),
  path: z.string().trim().min(1).max(1024),
});
routes.post("/sessions/:sessionId/git/files/restore", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = restoreSessionFileSchema.safeParse(body.data ?? {});
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    return c.json(
      await restoreSessionFile(c.req.param("sessionId"), parsed.data),
    );
  } catch (error) {
    return runtimeError(c, error);
  }
});

export const gitRoutes = routes;
