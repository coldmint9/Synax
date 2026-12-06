import { Hono } from "hono";
import { singleForkRequest } from "../../../modules/agent-runtime/fork-request.js";
import { forkSessionTitle } from "../../../modules/agent-runtime/session-title-service.js";
import { createHash } from "node:crypto";
import * as z from "zod/v4";
import type { AgentRun, AgentSession, CreateSessionRequest } from "../../../modules/agent-runtime/contracts.js";
import { agentRuntimeStore, agentSessionRuntime } from "../../../modules/agent-runtime/index.js";
import { runCoordinator } from "../../../modules/agent-runtime/run-coordinator.js";
import { assertNoSessionEngineRuns } from "../../../modules/agent-runtime/session-engine-lifecycle.js";
import { AgentRuntimeError, AgentValidationError } from "../../../modules/agent-runtime/runtime-errors.js";
import { runtimeHistory } from "../../../modules/agent-runtime/sidecar/runtime-history.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { RuntimeSidecarError } from "../../../modules/agent-runtime/sidecar/sidecar-client.js";
import { resolveProjectWorkspaceLocation, resolveRegisteredProjectWorkDir } from "../../../modules/agent-runtime/tools/workspace.js";
import { loadHistoricalVisualization } from "../../../modules/agent-runtime/visualization-history.js";
import { resolveGitWorkspaceSelection } from "../../../modules/git-workspaces.js";
import { authoritativeEditRequestId, projectRunStepForWire, readJson, runtimeError, validationError, runtimeRoute, runtimeBodyRoute } from "./shared.js";

const routes = new Hono();

routes.get("/sessions/:sessionId/history-audit", async (c) =>
  
  c.json(await runtimeHistory.auditSessionHistory(c.req.param("sessionId"))),
);
runtimeRoute(routes, "GET", "/sessions/:sessionId/history-window", async (c) => {
  const id = c.req.param("sessionId");
  return c.json(
    await runtimeHistory.historyWindowAuthoritative(id, c.req.query("cursor"), c.req.query("since"), c.req.query("view") === "timeline", c.req.query("before")),
  );
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/history-timeline", async (c) => {
  const id = c.req.param("sessionId");
  return c.json(
    await runtimeHistory.historyTimelineAuthoritative(
      id,
      Number(c.req.query("before") ?? Number.MAX_SAFE_INTEGER),
    ),
  );
});

runtimeRoute(routes, "GET", "/sessions/:sessionId/messages/:messageId/visualization", async (c) => {
  const sessionId = c.req.param("sessionId");
  {
    const message = await loadHistoricalVisualization(sessionId, c.req.param("messageId"));
    if (message === undefined) return c.json({ error: "Message not found." }, 404);
    if (message === null) return c.json({ message: null });
    if (Buffer.byteLength(JSON.stringify(message)) > 8 * 1024 * 1024)
      return c.json(
        { error: "Preview exceeds the response size limit." },
        413,
      );
    return c.json({ message });
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/messages", async (c) => {
  const sessionId = c.req.param("sessionId");
  {
    return c.json({
      items: await runtimeHistory.listMessageHistory(sessionId),
    });
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/messages/:messageId/content", async (c) => {
  const sessionId = c.req.param("sessionId");
  {
    const cursor = Number(c.req.query("cursor") ?? 0);
    const revision =
      c.req.query("revision") === undefined
        ? undefined
        : Number(c.req.query("revision"));
    return c.json(
      await runtimeHistory.messageContentAuthoritative(
        sessionId,
        c.req.param("messageId"),
        cursor,
        revision,
      ),
    );
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/runs", async (c) => {
  {
    const sessionId = c.req.param("sessionId");
    const [history, snapshot] = await Promise.all([
      runtimeHistory.listRunHistory(sessionId),
      runtimeSessionControl.uiSnapshotAuthoritative(sessionId),
    ]);
    const items = [...history] as Array<{
      id?: string;
    }>;
    if (
      snapshot.run &&
      !items.some(
        (item) =>
          item.id ===
          (
            snapshot.run as {
              id?: string;
            }
          ).id,
      )
    )
      items.unshift(snapshot.run);
    return c.json({ items });
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/runs/:runId", async (c) => {
  {
    const sessionId = c.req.param("sessionId");
    const runId = c.req.param("runId");
    const [runs, snapshot] = await Promise.all([
      runtimeHistory.listRunHistory(sessionId),
      runtimeSessionControl.uiSnapshotAuthoritative(sessionId),
    ]);
    const run = [...runs, ...(snapshot.run ? [snapshot.run] : [])].find(
      (item) =>
        (
          item as {
            id?: unknown;
          }
        ).id === runId,
    ) as AgentRun | undefined;
    if (!run || run.sessionId !== sessionId)
      return c.json({ error: "Run not found" }, 404);
    return c.json(run);
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/runs/:runId/steps", async (c) => {
  {
    const items = await runtimeHistory.listHistoryObjects(
      c.req.param("sessionId"),
      "list_steps",
    );
    return c.json({
      items: items
        .filter(
          (item) =>
            (
              item as {
                runId?: string;
              }
            ).runId === c.req.param("runId"),
        )
        .map((item) => projectRunStepForWire(item as never)),
    });
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/steps", async (c) => {
  return c.json({
    items: (await runtimeHistory.listHistoryObjects(
      c.req.param("sessionId"),
      "list_steps",
    )).map((item) => projectRunStepForWire(item as never)),
  });
});
const historyActionSchema = z.object({
  checkpointId: z.string().min(1).max(160),
  revision: z.number().int().nonnegative(),
  requestId: z.string().min(1).max(128),
  message: z.string().trim().min(1).max(100000).optional(),
  includeFiles: z.boolean().default(true),
  workspaceMode: z.enum(["new_worktree", "reuse_worktree"]).optional(),
});
const truncateHistorySchema = z.object({
  checkpointId: z.string().min(1).max(160),
  revision: z.number().int().nonnegative(),
  requestId: z.string().min(1).max(128),
  mode: z.enum(["session", "session_and_workspace"]).default("session"),
});
const forkActionSchema = historyActionSchema.extend({
  includeFiles: z.literal(false).default(false),
  workspaceMode: z.enum(["new_worktree", "reuse_worktree"]),
});
const fullForkActionSchema = forkActionSchema.omit({ checkpointId: true, revision: true }).strict()
  .transform((input) => ({ ...input, checkpointId: undefined, revision: 0 }));
routes.on(["GET", "POST"], "/sessions/:sessionId/checkpoints", async (c) => {
  let encoded = c.req.query("messageIds");
  if (c.req.method === "POST") {
    const body = await readJson(c);
    if (!body.ok) return c.json({ error: body.error }, 400);
    encoded = JSON.stringify((body.data as { messageIds?: unknown })?.messageIds);
  }
  let messageIds: string[] | undefined;
  if (encoded !== undefined) {
    let value: unknown;
    try {
      value = JSON.parse(encoded);
    } catch {
      return c.json({ error: "Invalid messageIds JSON" }, 400);
    }
    
    const parsed = z.array(z.string().min(1).max(256)).safeParse(value);
    if (!parsed.success) return validationError(c, parsed.error);
    messageIds = parsed.data;
  }
  try {
    {
      const sessionId = c.req.param("sessionId");
      const [head, checkpoints, bounds, control, readOnlyMessageIds] = await Promise.all([
        runtimeHistory.historyHeadAuthoritative(sessionId),
        runtimeHistory.listHistoryCheckpoints(sessionId, messageIds),
        runtimeHistory.messageHistoryBoundsAuthoritative(sessionId),
        runtimeSessionControl.controlState(sessionId) as Promise<{runtimeControl?:{historyRequestId?:string}}>,
        runtimeHistory.readOnlyMessageIds(sessionId, messageIds ?? []),
      ]);
      
      const messageSet = messageIds && messageIds.length > 0 ? new Set(messageIds) : undefined;
      return c.json({
        sessionId,
        readOnlyMessageIds,
        revision: head.revision,
        recoveryRequired: Boolean(control.runtimeControl?.historyRequestId),
        reason: null,
        forkReason: null,
        stopRequired: false,
        rollbackEnabled: checkpoints.length > 0,
        checkpoints: checkpoints
          .filter(
            (checkpoint) =>
              !messageSet ||
              messageSet.has(String(checkpoint.metadata.messageId ?? "")),
          )
          .map((checkpoint) => ({
            id: checkpoint.id,
            kind: checkpoint.metadata.kind === "input" ? "input" : "reply",
            messageId:
              typeof checkpoint.metadata.messageId === "string"
                ? checkpoint.metadata.messageId
                : null,
            stepId:
              typeof checkpoint.metadata.stepId === "string"
                ? checkpoint.metadata.stepId
                : null,
            available: checkpoint.metadata.readOnly !== true,
            canRollback:
              checkpoint.metadata.readOnly !== true &&
              checkpoint.metadata.messageId !== bounds.lastMessageId,
            reason:
              checkpoint.metadata.readOnly === true
                ? "READ_ONLY_HISTORY: this history was sealed by context compaction."
                : checkpoint.metadata.messageId === bounds.lastMessageId
                  ? "HISTORY_LATEST_NODE: the latest history node cannot be rolled back."
                  : null,
            transcriptOnly: checkpoint.metadata.transcriptOnly === true,
            destructive: false,
            hasLaterHistory: checkpoint.metadata.messageId !== bounds.lastMessageId,
            initialInput:
              checkpoint.metadata.kind === "input" &&
              bounds.firstMessageId === checkpoint.metadata.messageId,
          })),
      });
    }
  } catch (error) {
    return runtimeError(c, error);
  }
});
routes.post("/sessions/:sessionId/history/preview", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = z
    .object({
      checkpointId: z.string().min(1),
      action: z.enum(["rollback", "truncate_history", "fork"]),
      mode: z.enum(["session", "session_and_workspace"]).optional(),
      workspaceMode: z.enum(["new_worktree", "reuse_worktree"]).optional(),
      includeFiles: z.boolean().default(true),
    })
    .safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const sessionId = c.req.param("sessionId");
    {
      if (parsed.data.action === "fork") {
        if (!parsed.data.workspaceMode)
          throw new AgentValidationError(
            "Choose a new worktree or the existing worktree before forking.",
          );
        return c.json({
          ...(await runtimeHistory.previewForkAuthoritative(
            sessionId,
            parsed.data.checkpointId,
          )),
          workspaceMode: parsed.data.workspaceMode,
          warnings: [
            "The fork copies the immutable Rust history head. Workspace files are copied only when a new worktree is selected.",
          ],
        });
      }
      if (parsed.data.action === "truncate_history") {
        return c.json(await runtimeHistory.previewHistoryAuthoritative(
          sessionId,
          parsed.data.checkpointId,
          parsed.data.mode === "session_and_workspace",
        ));
      }
      return c.json(
        await runtimeHistory.previewHistoryAuthoritative(
          sessionId,
          parsed.data.checkpointId,
          parsed.data.includeFiles,
        ),
      );
    }
  } catch (error) {
    return runtimeError(c, error);
  }
});
routes.post("/sessions/:sessionId/history/edit", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = z.object({
    messageId: z.string().min(1).max(256),
    message: z.string().trim().min(1).max(100000),
    requestId: z.string().min(1).max(128),
    includeFiles: z.literal(false).optional(),
  }).safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const sessionId = c.req.param("sessionId");
    const result = await runtimeHistory.editMessageAuthoritative({ sessionId, ...parsed.data });
    await runCoordinator.submitAsync(sessionId, result.input,
      authoritativeEditRequestId(sessionId, parsed.data.requestId), "turn", { origin: "user" });
    return c.json({ sessionId, revision: result.revision });
  } catch (error) {
    return runtimeError(c, error);
  }
});
routes.get("/sessions/:sessionId/fork/progress", async (c) => {
  const sourceSessionId = c.req.param("sessionId");
  const requestId = c.req.query("requestId");
  if (!requestId) return c.json({ error: "requestId is required", code: "VALIDATION" }, 400);
  
  const targetId = `ars_fork_${createHash("sha256")
    .update(JSON.stringify([sourceSessionId, requestId]))
    .digest("hex")
    .slice(0, 32)}`;
  try {
    return c.json({ targetSessionId: targetId, ...(await runtimeHistory.forkProgress(targetId)) });
  } catch (error) {
    return runtimeError(c, error);
  }
});
for (const action of ["rollback", "fork", "fork-full"] as const) {
  routes.post(
    action === "fork-full" ? "/sessions/:sessionId/fork" : `/sessions/:sessionId/history/${action}`,
    async (c) => {
      const body = await readJson(c);
      if (!body.ok) return c.json({ error: body.error }, 400);
      const parsed = (
        action === "fork-full" ? fullForkActionSchema : action === "fork" ? forkActionSchema : historyActionSchema
      ).safeParse(body.data);
      if (!parsed.success) return validationError(c, parsed.error);
      try {
        const sessionId = c.req.param("sessionId"),
          input = parsed.data;
        {
          if (action !== "rollback") {
            const forkIdentity = createHash("sha256").update(JSON.stringify([sessionId, input.requestId])).digest("hex");
            const targetId = `ars_fork_${forkIdentity.slice(0, 32)}`;
            return (await singleForkRequest(targetId, JSON.stringify([sessionId, input.checkpointId, input.workspaceMode]), async () => {
            let existing: AgentSession | undefined;
            try { existing = await runtimeSessionControl.sessionSummaryAuthoritative(targetId); }
            catch (error) { if (!(error instanceof RuntimeSidecarError) || !["PROJECTION_MISSING", "NOT_FOUND"].includes(error.code)) throw error; }
            const forkFingerprint = createHash("sha256").update(JSON.stringify([sessionId, input.checkpointId, input.workspaceMode])).digest("hex");
            if (existing?.sessionMetadata?.forkRequestFingerprint && existing.sessionMetadata.forkRequestFingerprint !== forkFingerprint)
              throw new AgentRuntimeError("Fork request content changed.", "REQUEST_CONFLICT", 409);
            if (existing?.sessionMetadata?.forkCopyComplete) {
              return c.json({ sessionId: targetId, workspaceMode: input.workspaceMode, rollbackEnabled: true,
                revision: (await runtimeHistory.historyHeadAuthoritative(targetId)).revision, session: existing }, 201);
            }
            if (input.checkpointId) await runtimeHistory.historyCheckpointById(sessionId, input.checkpointId);
            const source = agentRuntimeStore.getSession(sessionId);
            const sourceBackend = (source.sessionMetadata?.backend ?? {}) as {
              id?: string;
              model?: string;
              workDir?: string;
              workspaceLocation?: unknown;
            };
            let workDir = ((existing?.sessionMetadata?.backend as { workDir?: string } | undefined)?.workDir) ?? sourceBackend.workDir;
            let sessionMetadata: Record<string, unknown> = {
              ...(source.sessionMetadata ?? {}),
              forkedFromSessionId: sessionId,
              forkedFromCheckpointId: input.checkpointId,
            };
            if (input.workspaceMode === "new_worktree" && !existing) {
              const projectLocation = resolveProjectWorkspaceLocation(
                source.projectId,
              );
              const selected = await resolveGitWorkspaceSelection(
                projectLocation ??
                  resolveRegisteredProjectWorkDir(source.projectId),
                source.projectId,
                { kind: "new-worktree" },
              );
              workDir = selected.workDir;
              sessionMetadata = {
                ...sessionMetadata,
                ...(selected.location
                  ? { workspaceLocation: selected.location }
                  : {}),
                gitWorkspace: {
                  kind: selected.kind,
                  branch: selected.branch,
                  path: selected.workDir,
                },
              };
            } else if (!workDir) {
              throw new AgentValidationError(
                "The source session has no reusable workspace.",
              );
            }
            if (existing) sessionMetadata = { ...existing.sessionMetadata };
            for (const key of ["runtimeControl", "executionLease", "nativeBackend", "contextCompaction", "contextCompactionEstimate", "inputQueue", "inputForceInjectId",
              "lastHistoryEdit", "lastHistoryRestore", "lastAcceptedRun", "deletedAt", "archivedAt", "archiveBatchId", "pinned",
              "forkCopyComplete", "forkInterrupted", "titleSource", "titleSummarized"]) delete sessionMetadata[key];
            sessionMetadata.forkPreparing = true;
            sessionMetadata.forkRequestFingerprint = forkFingerprint;
            sessionMetadata.forkRequestId = input.requestId;
            sessionMetadata.forkHostId = process.env.SYNAX_RUNTIME_HOST_ID ?? `local:${process.pid}`;
            const target = existing ? { ...existing, sessionMetadata } : agentSessionRuntime.create({
              projectId: source.projectId,
              nodeId: source.nodeId,
              profileId: source.profileId,
              prompt: source.prompt,
              backendId: sourceBackend.id as CreateSessionRequest["backendId"],
              model: sourceBackend.model,
              workDir,
              thinkingMode: source.thinkingMode,
              reasoningEffort: source.reasoningEffort ?? undefined,
              skillIds: source.skillIds,
              mcpServerIds: source.mcpServerIds,
              sessionMetadata,
            }, { id: targetId, forkPreparing: true });
            
            const siblingTitles = (
              (await runtimeSessionControl.listSessionProjection()) as AgentSession[]
            )
              .filter(
                (sibling) =>
                  sibling.id !== target.id &&
                  sibling.projectId === source.projectId &&
                  !sibling.sessionMetadata?.deletedAt &&
                  !sibling.sessionMetadata?.archivedAt,
              )
              .map((sibling) => sibling.title);
            const forkTitle = forkSessionTitle({
              sourceTitle: source.title ?? target.title,
              existingTitles: siblingTitles,
            });
            await runtimeSessionControl.ensureUiProjection(target.id);
            await agentRuntimeStore.flushSession(target.id);
            const forked = await runtimeHistory.cloneHistoryAuthoritative({
              sourceSessionId: sessionId,
              targetSessionId: target.id,
              checkpointId: input.checkpointId,
              fullHistory: action === "fork-full",
              revision: input.revision,
              requestId: input.requestId,
              sessionMetadata: target.sessionMetadata ?? {},
              
              allowSourceChanges: true,
            });
            const updated = await runtimeSessionControl.sessionPatch(
              target.id,
              `fork-session:${input.requestId}`,
              {
                status: "completed",
                activeRunId: null,
                completedAt: null,
                resultSummary: null,
                updatedAt: new Date().toISOString(),
                ...(forkTitle ? { title: forkTitle } : {}),
                sessionMetadata: {
                  ...forked.sessionMetadata,
                  forkPreparing: false,
                  forkCopyComplete: true,
                  forkInterrupted: null,
                  deletedAt: null,
                  forkRequestFingerprint: forkFingerprint,
                  forkedFromSessionId: sessionId,
                  forkedFromCheckpointId: input.checkpointId,
                },
              },
            );
            return c.json(
              {
                sessionId: target.id,
                workspaceMode: input.workspaceMode,
                rollbackEnabled: true,
                revision: forked.revision,
                session: updated,
              },
              201,
            );
            })).clone();
          }
          
          await assertNoSessionEngineRuns([sessionId], "restoring history");
          const result = await runtimeHistory.applyHistoryAuthoritative({
            sessionId,
            checkpointId: input.checkpointId!,
            revision: input.revision,
            requestId: input.requestId,
            action,
            message: input.message,
            includeFiles: input.includeFiles,
          });
          return c.json({
            sessionId: result.sessionId,
            revision: result.revision,
            runId: undefined,
          });
        }
      } catch (error) {
        return runtimeError(c, error);
      }
    },
  );
}
runtimeBodyRoute(routes, "POST", "/sessions/:sessionId/history/truncate_history", truncateHistorySchema, async (c, data) => {
  const result = await runtimeHistory.truncateHistoryAuthoritative({
    sessionId: c.req.param("sessionId"),
    ...data,
  });
  return c.json(result);
});
runtimeRoute(routes, "POST", "/sessions/:sessionId/history/recover", async (c) => {
  await runtimeHistory.recoverHistoryAuthoritative(c.req.param('sessionId'));
  return c.json({ recovered: true });
});
runtimeRoute(routes, "POST", "/sessions/:sessionId/history/visit", async (c) => {
  {
    await runtimeHistory.historyCommand({
      sessionId: c.req.param("sessionId"),
      requestId: `history-visit:${c.req.param("sessionId")}`,
      operation: "head_read",
      payload: {},
    });
    return c.json({ visited: true });
  }
});

export const historyRoutes = routes;
