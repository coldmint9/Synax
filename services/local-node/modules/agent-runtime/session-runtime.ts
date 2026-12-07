import { logger } from "../../infrastructure/runtime/logger.js";
import type { ProjectWorkspaceRoot } from "../project-workspace.js";
import type { WorkspaceLocation } from "../workspace-location.js";
import {
makeBackendBinding,
validateBackendTurnInput,
} from "./backends/backend-binding.js";
import { agentContextBuilder } from "./context-builder.js";
import {
  permissionTierSchema,
  type AgentSession,
  type CreateSessionRequest,
} from "./contracts.js";
import { agentEventService,type AgentEventService } from "./event-service.js";
import { createGoal } from "./goal-state.js";
import { interactionService } from "./interaction-service.js";
import { profileService,type ProfileService } from "./profile-service.js";
import { codeCells } from "./code-mode/cells.js";
import { AgentValidationError } from "./runtime-errors.js";
import { makeRuntimeId,nowIso } from "./runtime-ids.js";
import { sessionHooks } from "./session-hooks.js";
import { normalizeSessionPromptMetadata } from "./session-metadata.js";
import { isActiveRunStatus, isSessionEngineRun, stopSessionEngineRuns } from "./session-engine-lifecycle.js";
import {
rebuildSessionPermissionRules,
resolveInheritedPermissionTier,
seedSessionPermissionMetadata,
} from "./session-permissions.js";
import { agentRuntimeStore,type AgentRuntimeStore } from "./session-store.js";
import {
  isProvisionalComposerTitle,
  resolveInitialSessionTitle,
} from "./session-title-service.js";
import { resolveSessionUserRequest } from "./session-user-request.js";
import { resolveWorkspaceRoot } from "./tools/workspace.js";
import { markSessionCreated } from './session-recovery.js';
import { goalStopPatch } from './goal-runtime.js';
import {
  isInteractiveSideChat,
  sessionStopTargets,
} from './side-chat-contract.js';
import { effectiveMcpServers } from '../../infrastructure/mcp/effective-mcp-servers.js';






function autoMountedMcpServerIds(input: CreateSessionRequest): string[] {
  const flow = Boolean(
    (input.sessionMetadata as { flow?: unknown } | null)?.flow,
  );
  if (
    input.parentSessionId ||
    flow ||
    ['git-manager', 'git-merge-worker'].includes(input.profileId)
  )
    return [];
  try {
    return effectiveMcpServers()
      .filter(
        (server) =>
          server.enabled !== false &&
          !server.preparing &&
          !server.unavailableReason,
      )
      .map((server) => server.id);
  } catch {
    return [];
  }
}

export class AgentSessionRuntime {
  constructor(
    private readonly store: AgentRuntimeStore = agentRuntimeStore,
    private readonly profiles: ProfileService = profileService,
    private readonly events: AgentEventService = agentEventService,
  ) {}

  create(input: CreateSessionRequest, options?: { id?: string; forkPreparing?: boolean }): AgentSession {
    const started = Date.now();
    logger.info(
      {
        projectId: input.projectId,
        profileId: input.profileId,
        parentSessionId: input.parentSessionId ?? null,
        nodeId: input.nodeId ?? null,
      },
      "[agent-session] creating session…",
    );

    const parent = input.parentSessionId
      ? this.store.getSession(input.parentSessionId)
      : undefined;
    const seenAncestors = new Set<string>();
    for (
      let ancestor = parent;
      ancestor && !seenAncestors.has(ancestor.id);
      ancestor = ancestor.parentSessionId
        ? this.store.getSession(ancestor.parentSessionId)
        : undefined
    ) {
      seenAncestors.add(ancestor.id);
      if (
        ancestor.sessionMetadata?.runtimeControl ||
        (!isInteractiveSideChat(input) && ["interrupted", "cancelled", "paused"].includes(ancestor.status))
      )
        throw new AgentValidationError(
          "Cannot create a subagent while its ancestor is stopped or stopping.",
        );
    }
    validateBackendTurnInput(input.backendId ?? "native", input);
    const profile = this.profiles.assertCanStart(input.profileId, {
      parentSessionId: input.parentSessionId,
    });
    if (parent && parent.projectId !== input.projectId) {
      throw new AgentValidationError(
        "Sub-session projectId must match parent session projectId.",
      );
    }
    const createdAt = nowIso();
    
    
    
    const projectMcpServerIds = (
      input.mcpServerIds !== undefined
        ? input.mcpServerIds
        : autoMountedMcpServerIds(input)
    ).slice(0, 32);
    
    
    const namedTier =
      input.permissionTier ??
      (input.sessionMetadata as { permissionTier?: unknown } | null | undefined)
        ?.permissionTier;
    const seededTier =
      input.permissionTier !== undefined
        ? permissionTierSchema.parse(input.permissionTier)
        : namedTier !== undefined
          ? undefined
          : parent
            ? resolveInheritedPermissionTier(parent)
            : input.profileId === "synax"
              ? "auto"
              : undefined;
    const sessionMetadata = seedSessionPermissionMetadata(
      normalizeSessionPromptMetadata(input.sessionMetadata),
      {
        permissionTier: seededTier,
        permissionOverrides: input.permissionOverrides,
      },
    );
    if (sessionMetadata.permissionTier !== undefined)
      sessionMetadata.permissionTier = permissionTierSchema.parse(
        sessionMetadata.permissionTier,
      );
    const parentBackend = parent?.sessionMetadata?.backend as
      | {
          workDir?: string | null;
          workspaceLocation?: WorkspaceLocation;
          workspaceRoots?: ProjectWorkspaceRoot[];
          rootWorktrees?: Record<string, WorkspaceLocation>;
          workspaceBindingRevision?: number;
        }
      | undefined;
    const requestedWorkDir = input.workDir ?? parentBackend?.workDir ?? null;
    if (
      parent &&
      sessionMetadata.gitWorkspace === undefined &&
      parent.sessionMetadata?.gitWorkspace !== undefined
    ) {
      sessionMetadata.gitWorkspace = parent.sessionMetadata.gitWorkspace;
    }
    delete sessionMetadata.runtimeControl;
    const backend = makeBackendBinding(
      input.backendId ?? "native",
      input.model,
      requestedWorkDir ? resolveWorkspaceRoot(requestedWorkDir) : null,
    );
    const requestedLocation =
      (input.sessionMetadata?.workspaceLocation as
        | WorkspaceLocation
        | undefined) ??
      (input.workDir ? undefined : parentBackend?.workspaceLocation);
    if (requestedLocation) backend.workspaceLocation = requestedLocation;
    if (parentBackend?.rootWorktrees) backend.rootWorktrees = { ...parentBackend.rootWorktrees };
    if (parentBackend?.workspaceBindingRevision !== undefined) backend.workspaceBindingRevision = parentBackend.workspaceBindingRevision;
    if (parentBackend?.workspaceRoots) {
      const checkoutId = (parentBackend as { executionRootId?: string })
        .executionRootId;
      backend.workspaceRoots = parentBackend.workspaceRoots.map((root, index) => ({
        ...root,
        ...((root.id === checkoutId || (!checkoutId && index === 0)) &&
        backend.workDir
          ? {
              path: backend.workspaceLocation?.path ?? backend.workDir,
              ...(backend.workspaceLocation
                ? { location: backend.workspaceLocation }
                : {}),
            }
          : {}),
      }));
    }
    sessionMetadata.backend = backend;
    if (
      !options?.forkPreparing &&
      !parent &&
      (input.profileId === "synax" || input.profileId === "goal")
    ) {
      delete sessionMetadata.plan;
      delete sessionMetadata.goal;
      if (sessionMetadata.mode === "goal")
        sessionMetadata.goal = createGoal(
          resolveSessionUserRequest(
            { prompt: input.prompt, sessionMetadata },
            input.prompt,
          ),
          nowIso(),
        );
    }
    const title = resolveInitialSessionTitle({
      sessionMetadata,
      prompt: input.prompt,
    });
    
    if (options?.forkPreparing) delete sessionMetadata.titleStartedFromRequest;
    else if (
      isProvisionalComposerTitle({
        sessionMetadata,
        prompt: input.prompt,
        title,
      })
    )
      sessionMetadata.titleStartedFromRequest = true;
    const sessionDraft: AgentSession = {
      id: options?.id ?? makeRuntimeId("ars"),
      projectId: input.projectId,
      parentSessionId: input.parentSessionId ?? null,
      childSessionIds: [],
      nodeId: input.nodeId ?? null,
      profileId: profile.id,
      status: options?.forkPreparing ? "completed" : "running",
      title,
      prompt: input.prompt,
      contextSnapshotId: null,
      thinkingMode: input.thinkingMode ?? profile.defaultThinkingMode,
      reasoningEffort: input.reasoningEffort ?? null,
      permissionRules: [],
      createdAt,
      updatedAt: createdAt,
      completedAt: null,
      resultSummary: null,
      blockedReason: null,
      skillIds: input.skillIds ?? [],
      mcpServerIds: projectMcpServerIds,
      activeRunId: null,
      pendingResumeToken: null,
      sessionMetadata,
    };
    const session: AgentSession = {
      ...sessionDraft,
      permissionRules: rebuildSessionPermissionRules(
        sessionDraft,
        profile.permissionDefaults,
      ),
    };
    const saved = this.store.createSession(session);
    if (options?.forkPreparing) return saved;
    const bundle = agentContextBuilder.build(input.projectId, {
      nodeId: input.nodeId ?? undefined,
      profileId: profile.id,
      sessionId: saved.id,
    });
    this.store.updateSession(saved.id, {
      contextSnapshotId: bundle.id,
      updatedAt: nowIso(),
    });
    this.events.append({
      sessionId: saved.id,
      type: "session_started",
      summary: `${profile.label} session started`,
      payload: {
        profileId: profile.id,
        parentSessionId: saved.parentSessionId,
        contextSnapshotId: bundle.id,
      },
    });
    if (parent && !isInteractiveSideChat(saved)) {
      this.events.append({
        sessionId: parent.id,
        type: "subsession_started",
        summary: `Started ${profile.label} sub-session`,
        payload: {
          childSessionId: saved.id,
          profileId: profile.id,
          inheritedPermission: true,
        },
      });
    }
    const created = this.store.getSession(saved.id);
    void sessionHooks.emit({ type: "session:created", session: created });
    logger.info(
      {
        sessionId: created.id,
        projectId: created.projectId,
        profileId: created.profileId,
        parentSessionId: created.parentSessionId,
        title: created.title,
        durationMs: Date.now() - started,
      },
      "[agent-session] session created",
    );
    markSessionCreated(created.id);
    return created;
  }

  get(sessionId: string): AgentSession {
    return this.store.getSession(sessionId);
  }

  list(filter: {
    projectId?: string;
    nodeId?: string;
    status?: string;
    limit?: number;
  }): AgentSession[] {
    return this.store.listSessions(filter);
  }

  listSessionTree(sessionId: string): AgentSession[] {
    return this.store.listSessionTree(sessionId);
  }

  /** Stop the current run and preserve its transcript. */
  cancel(sessionId: string): AgentSession {
    return this.stopTree(sessionId, "interrupted");
  }

  
  interrupt(sessionId: string): AgentSession {
    return this.stopTree(sessionId, "interrupted");
  }

  private stopTree(sessionId: string, rootStatus: "interrupted"): AgentSession {
    
    const tree = sessionStopTargets(
      this.store.listSessionTree(sessionId),
      sessionId,
    );
    const targets = tree.filter(
      (session) =>
        session.id === sessionId ||
        session.activeRunId ||
        session.sessionMetadata?.runtimeControl ||
        [
          "queued",
          "running",
          "waiting_permission",
          "waiting_input",
          "interrupted",
          "cancelled",
        ].includes(session.status),
    );
    const ids = targets.map((session) => session.id);
    const capturedRuns = targets.flatMap((session) =>
      this.store.listRuns(session.id).filter((run) => isActiveRunStatus(run.status) && isSessionEngineRun(run)),
    );
    // Capture loop identities before publishing the terminal mirror state.
    // A background stop must never enumerate a newly admitted run.
    void stopSessionEngineRuns({ sessionIds: ids, capturedRuns, reason: "User stopped run." }).catch(error => {
      logger.error({ sessionId, runIds: capturedRuns.map((run) => run.id), error }, "Stopped run cleanup failed");
    });
    for (const session of targets)
      this.stopOne(session.id, session.id === sessionId ? rootStatus : "interrupted");
    return this.store.getSession(sessionId);
  }

  private stopOne(sessionId: string, status: "interrupted"): void {
    
    this.store.updateSessionMetadata(sessionId, {
      manualStop: { at: nowIso(), reason: "Stopped by user." },
      ...goalStopPatch(this.store.getSession(sessionId)),
    });
    interactionService.cancel(sessionId);
    const current = this.store.getSession(sessionId);
    const now = nowIso();
    const reason = "User stopped run.";

    for (const run of this.store
      .listRuns(sessionId)
      .filter(
        (run) =>
          run.id === current.activeRunId ||
          ["queued", "running", "waiting_permission", "waiting_input"].includes(
            run.status,
          ),
      )) {
      this.store.updateRun(run.id, {
        status: "interrupted",
        completedAt: now,
        stopReason: reason,
      });
      for (const step of this.store.listRunSteps(run.id)) {
        if (!step.completedAt) {
          this.store.updateRunStep(step.id, {
            status: "cancelled",
            completedAt: now,
            finishReason: "cancelled",
          });
        }
      }
    }
    this.store.updateSession(sessionId, {
      status,
      updatedAt: now,
      completedAt: now,
      resultSummary: reason,
      blockedReason: null,
      activeRunId: null,
      pendingResumeToken: null,
    });
    this.events.append({
      sessionId,
      type: "progress_updated",
      summary: "Session stopped",
      payload: { reason, preservedEvents: true, resumable: false },
    });
  }

  delete(sessionId: string): string[] {
    
    codeCells.disposeSession(sessionId);
    return this.store.deleteSessionTree(sessionId);
  }

  archive(sessionId: string) {
    codeCells.disposeSession(sessionId);
    return this.store.archiveSessionTree(sessionId);
  }
}

export const agentSessionRuntime = new AgentSessionRuntime();
