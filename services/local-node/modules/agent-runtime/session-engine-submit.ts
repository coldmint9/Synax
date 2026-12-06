import { taskWatchOf } from "./background-task-watch.js";
import { randomUUID } from "node:crypto";
import { resolveGatewaySelection } from "../../infrastructure/llm-runtime/gateway.js";
import { synaxDeployment } from "../../infrastructure/runtime/env.js";
import {
  outputProtocolOptions,
  resolveMaxOutputTokens,
  resolveOutputReserve,
} from "../../infrastructure/llm-runtime/model-output-limits.js";
import { mapThinkingModeToReasoningEffort } from "../../infrastructure/llm-runtime/thinking-mode-strategy.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import { NATIVE_IMAGE_MEDIA_TYPES } from "../../infrastructure/llm-runtime/media-profile.js";
import {
  resolveMaxRequestBytes,
} from "./context-payload-budget.js";
import type { AgentRun } from "./contracts.js";
import { bridgeEngineParts } from "./engine-media-bridge.js";
import { acceptsInputMedia, nativeInputCapabilities } from "./media-capabilities.js";
import { buildNativeStepContext, assertChildToolSetNotEmpty } from "./native-step-context.js";
import type { AcceptedRuntimeInput } from "./run-admission.js";
import { AgentRuntimeError, toRuntimeError } from "./runtime-errors.js";
import { currentRuntimeHostId } from "./runtime-recovery.js";
import { snapshotRuntimeReminder } from "./runtime-request-snapshot.js";
import { modelContextLimit } from "./session-context-limit.js";
import { sessionEngineApproval } from "./session-engine-approval.js";
import { isUnrestrictedPermissionRules, sessionAccess } from "./permission-tiers.js";
import {
  SESSION_ENGINE_LOOP_KEY,
  SESSION_ENGINE_RUN_KEY,
  isActiveRunStatus,
  trackSessionEngineRun,
} from "./session-engine-lifecycle.js";
import { resolveTurnUserMessage } from "./session-user-request.js";
import { stageTurnReferences } from "./turn-reference-state.js";
import { sessionHooks } from "./session-hooks.js";
import { agentRuntimeStore } from "./session-store.js";
import { toolRegistry } from "./tool-registry.js";
import { ACCEPTANCE_REVIEW_TOOL_ID } from "./turn-acceptance.js";
import {
  classifyTool,
  declaredToolRoute,
  executableToolDeclarations,
  executableToolSet,
  resolveDeploymentCapabilities,
  resolveReachableTools,
} from "./tool-placement.js";
import { RuntimeSidecarError } from "./sidecar/sidecar-client.js";
import { runtimeHistory } from "./sidecar/runtime-history.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";
import {
  SESSION_PROTOCOL_VERSION,
  type SessionControlReceipt,
  type SessionSubmitProvider,
  type SessionSubmitRequest,
  type SessionSubmitTool,
} from "./sidecar/runtime-facade.js";

export interface SessionEngineSubmitInput {
  sessionId: string;
  run: AgentRun;
  runtime: AcceptedRuntimeInput;
  requestId: string;
  signal?: AbortSignal;
  




  unattended?: boolean;
}








function canPresentApproval(session: {
  sessionMetadata?: { archivedAt?: unknown; deletedAt?: unknown } | null;
}): boolean {
  const metadata = session.sessionMetadata ?? {};
  return !metadata.archivedAt && !metadata.deletedAt;
}










export async function findSessionEngineRunByRequestId(
  sessionId: string,
  requestId: string,
): Promise<AgentRun | undefined> {
  const matches = (value: unknown): value is AgentRun => {
    const run = value as AgentRun | null | undefined;
    return Boolean(
      run &&
      typeof run.id === "string" &&
      run.sessionId === sessionId &&
      (run.metadata?.runtime as { requestId?: unknown } | undefined)
        ?.requestId === requestId,
    );
  };
  if (agentRuntimeStore.tryGetSession(sessionId)) {
    const local = agentRuntimeStore.listRuns(sessionId).find(matches);
    if (local) return local;
  }
  try {
    const snapshot = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
    if (matches(snapshot.run)) return snapshot.run as AgentRun;
  } catch (error) {
    if (!(error instanceof RuntimeSidecarError)) throw error;
  }
  return (await runtimeHistory.listRunHistory(sessionId)).find(matches);
}

type PreparedTool = Awaited<
  ReturnType<typeof buildNativeStepContext>
>["tools"][number];


function declaredTools(tools: PreparedTool[]): PreparedTool[] {
  const deployment = synaxDeployment();
  const capabilities = resolveDeploymentCapabilities(deployment);
  const reachable = new Set(
    resolveReachableTools(
      deployment,
      capabilities,
      tools.map((tool) => tool.runtimeName),
    ),
  );
  return executableToolDeclarations(
    tools.filter((tool) => reachable.has(tool.runtimeName)),
    executableToolSet(capabilities),
  );
}

function submitTools(
  sessionId: string,
  tools: PreparedTool[],
): SessionSubmitTool[] {
  const registered = new Map(
    toolRegistry.listForSession(sessionId).map((tool) => [tool.id, tool]),
  );
  return tools.map((tool) => {
    const declaration: SessionSubmitTool = {
      name: tool.name,
      route: declaredToolRoute(tool.name, tool.runtimeName),
      description: tool.description,
      inputSchema: tool.inputSchema,
    };
    const entry = registered.get(tool.runtimeName);
    if (entry) {
      declaration.category = entry.category;
      declaration.mutability = entry.mutability;
    }
    const idleTimeoutMs = classifyTool(tool.runtimeName).idleTimeoutMs;
    if (idleTimeoutMs !== undefined) declaration.idleTimeoutMs = idleTimeoutMs;
    return declaration;
  });
}


function mib(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)} MiB`;
}


const MAX_FRAME_BYTES = 1024 * 1024;

const SUBMIT_FRAME_RESERVE_BYTES = 16 * 1024;


function submitFrameLimit(): number {
  return MAX_FRAME_BYTES - SUBMIT_FRAME_RESERVE_BYTES;
}


function assertSubmitFitsFrame(submit: SessionSubmitRequest): void {
  const frameBytes = Buffer.byteLength(JSON.stringify(submit));
  const limit = submitFrameLimit();
  if (frameBytes <= limit) return;
  throw new AgentRuntimeError(
    `This turn is too large to send (${mib(frameBytes)}); the runtime accepts ${mib(limit)} for one message. Shorten the message.`,
    "SUBMIT_FRAME_TOO_LARGE",
    413,
  );
}













export async function submitSessionEngineRun(
  input: SessionEngineSubmitInput,
): Promise<{ run: AgentRun; reused: boolean }> {
  
  
  const unstage = stageTurnReferences(
    input.sessionId,
    input.runtime.input.referenceContext,
  );
  try {
    return await submitStagedSessionEngineRun(input);
  } finally {
    unstage();
  }
}

async function submitStagedSessionEngineRun(
  input: SessionEngineSubmitInput,
): Promise<{ run: AgentRun; reused: boolean }> {
  input.signal?.throwIfAborted();
  const { sessionId, requestId, runtime } = input;
  const session = agentRuntimeStore.getSession(sessionId);
  const turn = runtime.input;
  const previousWatch = runtime.inputOrigin === "user" || (runtime.queueItem && runtime.queueItem.messageSource !== "system_injection")
    ? taskWatchOf(session) : undefined;
  const watchHandoff = previousWatch && !previousWatch.paused && !previousWatch.cancelled
    ? `This user turn takes over the pending background task follow-up for process ${previousWatch.processId}. Apply the latest user instructions. If continued monitoring is still wanted, call task.watch again with the current next step after handling this message.`
    : undefined;
  const execution = {
    runId: input.run.id,
    sessionId,
    epoch: randomUUID(),
    hostId: currentRuntimeHostId(),
  };
  const prompt = resolveTurnUserMessage({
    message: turn.message,
    contentParts: turn.contentParts,
    sessionPrompt: session.prompt,
  });

  const selection = await resolveGatewaySelection({
    projectId: session.projectId,
    purpose: turn.purpose ?? "agent",
    model: turn.model,
  });
  input.signal?.throwIfAborted();
  const reasoningEffort =
    turn.reasoningEffort ??
    mapThinkingModeToReasoningEffort(session.thinkingMode);
  const maxRequestBytes = resolveMaxRequestBytes(
    selection.config,
    selection.apiFormat,
  );
  const inputCapabilities = nativeInputCapabilities(selection);
  const imageMediaTypes = NATIVE_IMAGE_MEDIA_TYPES.filter((mediaType) =>
    acceptsInputMedia(inputCapabilities, "image", mediaType),
  );
  const explicitOutputLimit = turn.maxTokens ?? selection.config.maxOutputTokens;
  const provider: SessionSubmitProvider = {
    apiFormat: selection.apiFormat,
    providerId: selection.providerId,
    model: selection.modelId,
    baseUrl: selection.config.baseUrl ?? selection.provider.api,
    apiKey:
      selection.config.apiKey ??
      (selection.config.options?.apiKey as string | undefined) ??
      selection.provider.env
        .map((name) => process.env[name]?.trim())
        .find(Boolean),
    headers: selection.config.options?.headers as
      | Record<string, string>
      | undefined,
    ...(selection.config.suppressBetaHeaders
      ? { suppressBetaHeaders: true }
      : {}),
    ...(selection.config.reservedToolPrefixes
      ? { reservedToolPrefixes: selection.config.reservedToolPrefixes }
      : {}),
    providerOptions: selection.config.options?.providerOptions,
    purpose: turn.purpose ?? "agent",
    reasoningEffort,
    reasoningCapable: Boolean(selection.modelDef.reasoning),
    supportedReasoningEfforts: selection.modelDef.supportedReasoningEfforts,
    temperature: turn.temperature,
    maxOutputTokens: resolveMaxOutputTokens(
      selection.modelDef,
      explicitOutputLimit,
    ),
    ...outputProtocolOptions(selection, reasoningEffort),
    maxRequestBytes,
    ...(imageMediaTypes.length
      ? {
          imageInput: {
            mediaTypes: imageMediaTypes,
            maxFileBytes: inputCapabilities.maxFileBytes,
          },
        }
      : {}),
    cachePolicy: {
      adapter: selection.provider.npm,
      mode: selection.config.options?.promptCaching,
      chatBreakpoints: selection.config.options?.chatCacheBreakpoints,
      sessionId,
      projectId: session.projectId,
    },
  };

  const contentParts = turn.contentParts?.length
    ? bridgeEngineParts(turn.contentParts, session.projectId)
    : undefined;
  
  
  
  const turnReferences =
    turn.referenceContext?.references ?? turn.references;
  const runDocument: AgentRun = {
    ...input.run,
    metadata: {
      ...input.run.metadata,
      [SESSION_ENGINE_RUN_KEY]: "rust",
      executionLease: { ...execution, closed: false },
      contextLimit: modelContextLimit(selection.modelDef),
    },
  };
  input.signal?.throwIfAborted();

  const prepared = await buildNativeStepContext(
    sessionId,
    { ...turn, executionContext: execution },
    prompt,
    0,
    runDocument,
  );
  input.signal?.throwIfAborted();
  const declared = declaredTools(prepared.tools);
  if (declared.some((tool) => tool.runtimeName === ACCEPTANCE_REVIEW_TOOL_ID))
    runDocument.metadata.turnAcceptanceRequired = true;
  
  
  assertChildToolSetNotEmpty(
    session,
    declared,
    () => "no declared tool has an executor in the engine",
  );
  
  const approval = sessionEngineApproval(session, declared);
  const skillLoad = declared.find((tool) => tool.runtimeName === "skill.load");
  const beforeModelTools = skillLoad
    ? prepared.beforeModelTools?.map((call) => ({ ...call, name: skillLoad.name }))
    : undefined;

  const { content: runtimeReminder } = snapshotRuntimeReminder(
    {},
    [...prepared.runtimeSections, watchHandoff ?? ""],
    [],
  );
  const submit: SessionSubmitRequest = {
    sessionId,
    runId: input.run.id,
    requestId,
    protocolVersion: SESSION_PROTOCOL_VERSION,
    mode: "continue",
    input: {
      message: prompt,
      ...(contentParts?.length ? { contentParts } : {}),
      ...(turn.messageSource ? { messageSource: turn.messageSource } : {}),
      ...(turn.reasoningEffort
        ? { reasoningEffort: turn.reasoningEffort }
        : {}),
      ...(turnReferences?.length ? { references: turnReferences } : {}),
    },
    provider,
    contextPolicy: {
      contextLimit: selection.modelDef.contextLimit ?? 200_000,
      inputLimit: selection.modelDef.inputLimit,
      outputReserve: resolveOutputReserve(selection.modelDef, reasoningEffort, explicitOutputLimit),
      maxPayloadBytes: maxRequestBytes,
    },
    policy: {
      workspaceRoot: runtime.workDir,
      access: sessionAccess(session.permissionRules ?? []),
      approval: approval.approval,
      
      
      
      unrestricted: isUnrestrictedPermissionRules(session.permissionRules ?? []),
      ...(approval.rules.length ? { rules: approval.rules } : {}),
      ...(input.unattended ? { unattended: true } : {}),
      
      
      
      ...(canPresentApproval(session) ? {} : { answerable: false }),
    },
    context: {
      systemPrompt: prepared.systemPrompt,
      ...(runtimeReminder ? { runtimeReminder } : {}),
      ...(beforeModelTools?.length ? { beforeModelTools } : {}),
      retainedSkills: prepared.retainedSkills ?? {},
      prompt: [],
      skills: [],
      memory: {},
      flow: prepared.flowSnapshot ? { snapshot: prepared.flowSnapshot } : {},
      references: [],
    },
    tools: submitTools(sessionId, declared),
    persist: true,
    runDocument: { ...runDocument },
  };
  assertSubmitFitsFrame(submit);

  let receipt: SessionControlReceipt | undefined;
  
  await agentRuntimeStore.flushSession(sessionId);
  let fence = await runtimeSessionControl.snapshotAuthoritative(sessionId);
  for (let attempt = 0; ; attempt++) {
    input.signal?.throwIfAborted();
    try {
      receipt = await runtimeSessionControl.sessionSubmit({
        ...submit,
        epoch: fence.epoch,
        revision: fence.revision,
      });
      break;
    } catch (error) {
      if (
        error instanceof RuntimeSidecarError &&
        (error.code === "STALE_REVISION" || error.code === "STALE_EPOCH") &&
        attempt < 2
      ) {
        await agentRuntimeStore.flushSession(sessionId);
        fence = await runtimeSessionControl.snapshotAuthoritative(sessionId);
        continue;
      }
      
      if (
        error instanceof RuntimeSidecarError &&
        error.code === "REQUEST_CONFLICT"
      ) {
        const prior = await findSessionEngineRunByRequestId(
          sessionId,
          requestId,
        );
        if (
          prior &&
          (prior.metadata.runtime as { inputHash?: string } | undefined)
            ?.inputHash === runtime.inputHash
        )
          return { run: prior, reused: true };
      }
      throw toRuntimeError(error);
    }
  }
  if (!receipt)
    throw new AgentRuntimeError(
      "The Rust session engine did not answer the submit.",
      "SESSION_ENGINE_UNAVAILABLE",
      503,
    );

  const queued = (receipt as { queued?: boolean }).queued === true;
  const reused = receipt.runId !== input.run.id;
  let accepted: AgentRun;
  if (reused) {
    input.signal?.throwIfAborted();
    const prior = await findSessionEngineRunByRequestId(sessionId, requestId);
    if (!prior)
      throw new AgentRuntimeError(
        "The session engine accepted the request but its run is not readable yet.",
        "RUN_NOT_READABLE",
        503,
      );
    accepted = prior;
  } else {
    accepted = queued
      ? { ...runDocument, status: "queued" }
      : { ...runDocument, status: "running" };
  }

  if (!queued && !reused) {
    
    try {
      await runtimeSessionControl.runPatch(
        sessionId,
        receipt.runId,
        `engine-loop:${receipt.runId}`,
        {
          metadata: {
            [SESSION_ENGINE_LOOP_KEY]: receipt.loopId,
            [SESSION_ENGINE_RUN_KEY]: "rust",
          },
        },
      );
    } catch (error) {
      logger.warn(
        {
          sessionId,
          runId: receipt.runId,
          error: error instanceof Error ? error.message : String(error),
        },
        "[session-engine] run loop identity could not be persisted",
      );
    }
    try {
      const snapshot = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
      if (snapshot.run?.id === receipt.runId)
        accepted = {
          ...(snapshot.run as AgentRun),
          metadata: {
            ...(snapshot.run as AgentRun).metadata,
            [SESSION_ENGINE_LOOP_KEY]: receipt.loopId,
            [SESSION_ENGINE_RUN_KEY]: "rust",
          },
        };
    } catch {
      
    }
  }

  
  if (isActiveRunStatus(accepted.status))
    trackSessionEngineRun(sessionId, accepted.id);
  agentRuntimeStore.acceptRunProjection(accepted);
  if (!reused && agentRuntimeStore.tryGetSession(sessionId)) {
    agentRuntimeStore.updateSession(sessionId, {
      status: queued ? "queued" : "running",
      ...(queued ? {} : { activeRunId: receipt.runId }),
      updatedAt: new Date().toISOString(),
    });
  }
  if (!reused)
    void sessionHooks
      .emit({ type: "run:started", sessionId, runId: accepted.id })
      .catch(() => {});
  logger.info(
    {
      sessionId,
      runId: receipt.runId,
      loopId: receipt.loopId,
      queued,
      reused,
      provider: selection.providerId,
      tools: submit.tools.length,
    },
    "[session-engine] run submitted to the Rust session engine",
  );
  return { run: accepted, reused };
}
