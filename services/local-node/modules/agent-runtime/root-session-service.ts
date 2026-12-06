











import { assertLlmProviderConfigured } from "../../infrastructure/llm-runtime/provider-check.js";
import { getGlobalConfigForRuntime } from "../../infrastructure/runtime/config/config-store.js";
import { resolveGitWorkspaceSelection } from "../git-workspaces.js";
import { findMediaModel } from "../media/catalog.js";
import {
  projectWorkspaceRoots,
  readWorkspaceProject,
  workspaceMemberScope,
  workspaceRootHostPath,
  workspaceRootLocation,
} from "../project-workspace.js";
import { readBackendBinding } from "./backends/backend-binding.js";
import type { AgentSession, CreateSessionRequest } from "./contracts.js";
import { AgentRuntimeError } from "./runtime-errors.js";
import { ensureSessionRecovered } from "./session-recovery.js";
import { sessionModeMetadata } from "./session-mode.js";
import { agentSessionRuntime } from "./session-runtime.js";
import { agentRuntimeStore } from "./session-store.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";
import {
  resolveProjectWorkspaceLocation,
  resolveRegisteredProjectWorkDir,
} from "./tools/workspace.js";





export class RootSessionUnprocessableError extends Error {
  readonly status = 422;
  constructor(message: string) {
    super(message);
    this.name = "RootSessionUnprocessableError";
  }
}

export interface CreateRootSessionOptions {
  
  id?: string;
}





export async function createRootSession(
  input: CreateSessionRequest,
  options: CreateRootSessionOptions = {},
): Promise<AgentSession> {
  const ancestors = new Set<string>();
  for (let parentId = input.parentSessionId; parentId && !ancestors.has(parentId);) {
    ancestors.add(parentId);
    await ensureSessionRecovered(parentId);
    await agentRuntimeStore.hydrateSession(parentId);
    parentId = agentRuntimeStore.getSession(parentId).parentSessionId ?? undefined;
  }
  
  const project = readWorkspaceProject(input.projectId);
  const members = project ? projectWorkspaceRoots(project) : [];
  const requestedRootId = input.gitWorkspace?.rootId;
  const startMember = requestedRootId
    ? members.find((item) => item.id === requestedRootId)
    : members.find((item) => item.status === "available");
  if (requestedRootId && (!startMember || startMember.status !== "available"))
    throw new AgentRuntimeError("所选仓库不存在或不可用。", "GIT_WORKSPACE_ERROR", 404);
  const projectLocation = startMember
    ? workspaceRootLocation(startMember)
    : resolveProjectWorkspaceLocation(input.projectId);
  const gitScope = startMember
    ? workspaceMemberScope(input.projectId, startMember.id)
    : input.projectId;
  if (input.mediaGeneration) {
    const config = getGlobalConfigForRuntime();
    const { providerId, modelId, capability } = input.mediaGeneration;
    const mediaModel = findMediaModel(config, providerId, modelId);
    if (
      capability &&
      !mediaModel.capabilities.operations.some((operation) =>
        operation.endsWith(capability === "image_generation" ? "image" : "video"),
      )
    )
      throw new RootSessionUnprocessableError("Media model does not support the selected capability.");
    if (!config.providerConnections[providerId]?.apiKey)
      throw new RootSessionUnprocessableError("Media provider API key is not configured.");
  } else {
    assertLlmProviderConfigured(input.projectId);
  }
  let createInput: CreateSessionRequest = input;
  
  
  
  if (input.mode) {
    createInput = {
      ...createInput,
      sessionMetadata: {
        ...(input.sessionMetadata ?? {}),
        ...sessionModeMetadata(input.mode),
      },
    };
  }
  if (input.gitWorkspace) {
    const selected = await resolveGitWorkspaceSelection(
      projectLocation ?? resolveRegisteredProjectWorkDir(input.projectId),
      gitScope,
      input.gitWorkspace,
    );
    createInput = {
      ...createInput,
      workDir: selected.workDir,
      sessionMetadata: {
        ...(createInput.sessionMetadata ?? {}),
        ...(selected.location ? { workspaceLocation: selected.location } : {}),
        gitWorkspace: {
          rootId: startMember?.id ?? input.gitWorkspace.rootId ?? input.projectId,
          kind: selected.kind,
          branch: selected.branch,
          path: selected.workDir,
        },
      },
    };
  } else if (!input.parentSessionId && startMember) {
    createInput = {
      ...createInput,
      workDir: workspaceRootHostPath(startMember),
      sessionMetadata: {
        ...(createInput.sessionMetadata ?? {}),
        workspaceLocation: workspaceRootLocation(startMember),
      },
    };
  }
  const session = agentSessionRuntime.create(createInput, options.id ? { id: options.id } : undefined);
  
  if (startMember && !input.parentSessionId) {
    const backend = readBackendBinding(agentRuntimeStore.getSession(session.id));
    agentRuntimeStore.updateSessionMetadata(session.id, {
      backend: { ...backend, executionRootId: startMember.id },
    });
  }
  if (input.mediaGeneration) {
    agentRuntimeStore.updateSession(session.id, {
      status: "completed",
      updatedAt: new Date().toISOString(),
    });
  }
  await runtimeSessionControl.ensureUiProjection(session.id);
  return session;
}
