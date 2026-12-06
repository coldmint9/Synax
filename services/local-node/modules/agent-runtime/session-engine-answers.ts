import { logger } from "../../infrastructure/runtime/logger.js";
import type {
  AgentSession,
  PermissionDecision,
  PermissionReply,
} from "./contracts.js";
import type {
  AgentInteraction,
  InteractionReply,
} from "./control-contracts.js";
import { grantProjectTool } from "./project-tool-grants.js";
import { AgentRuntimeError, toRuntimeError } from "./runtime-errors.js";
import {
  sessionEngineEnabled,
} from "./session-engine-lifecycle.js";
import { projectSessionState } from "./session-projection.js";
import { runtimeHistory } from "./sidecar/runtime-history.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";







type EngineInteraction = AgentInteraction & { engine?: string };








type AnswerOwner = "engine" | "node" | "unknown";









function answerOwner(engineMarked: boolean | undefined): AnswerOwner {
  if (engineMarked === true) return "engine";
  if (engineMarked === false) return "node";
  return "unknown";
}





function engineDidNotOwnIt(owner: AnswerOwner, error: unknown): boolean {
  if (owner !== "unknown") return false;
  const code = toRuntimeError(error).code;
  return code === "PERMISSION_NOT_PENDING" || code === "INTERACTION_NOT_PENDING";
}

function decisionFrom(
  items: unknown[],
  permissionId: string,
): PermissionDecision | undefined {
  return items.find(
    (item) =>
      item &&
      typeof item === "object" &&
      (item as { id?: unknown }).id === permissionId,
  ) as PermissionDecision | undefined;
}

function interactionFrom(
  items: unknown[],
  interactionId: string,
): EngineInteraction | undefined {
  return items.find(
    (item) =>
      item &&
      typeof item === "object" &&
      (item as { id?: unknown }).id === interactionId,
  ) as EngineInteraction | undefined;
}









export async function answerEnginePermissionIfOwned(input: {
  sessionId: string;
  permissionId: string;
  reply: PermissionReply;
  message?: string;
}): Promise<boolean> {
  if (!(await sessionEngineEnabled())) return false;
  try {
    await runtimeSessionControl.sessionAnswerPermission({
      sessionId: input.sessionId,
      requestId: `permission-answer:${input.permissionId}:${input.reply}`,
      permissionId: input.permissionId,
      reply: input.reply,
      ...(input.message ? { message: input.message } : {}),
    });
    return true;
  } catch (error) {
    const mapped = toRuntimeError(error);
    if (mapped.code === "PERMISSION_NOT_PENDING") return false;
    throw mapped;
  }
}









export async function answerEnginePermission(input: {
  sessionId: string;
  permissionId: string;
  reply: PermissionReply;
  message?: string;
}): Promise<{ decision: PermissionDecision; session?: AgentSession } | null> {
  const { sessionId, permissionId } = input;
  const previous = decisionFrom(
    await runtimeHistory.listHistoryObjects(sessionId, "list_permissions"),
    permissionId,
  );
  const marked =
    previous === undefined ? undefined : previous.metadata?.engine === "rust";
  const owner = answerOwner(marked);
  if (owner === "node") return null;
  if (owner === "unknown" && !(await sessionEngineEnabled()))
    throw new AgentRuntimeError(
      "The Rust session engine this pending call belongs to is not available.",
      "SESSION_ENGINE_UNAVAILABLE",
      503,
    );
  if (previous?.resolvedAt) {
    if (previous.userReply === input.reply) return { decision: previous };
    throw new AgentRuntimeError(
      "Permission was already resolved differently.",
      "PERMISSION_CONFLICT",
      409,
    );
  }
  let receipt: Awaited<ReturnType<typeof runtimeSessionControl.sessionAnswerPermission>>;
  try {
    receipt = await runtimeSessionControl.sessionAnswerPermission({
      sessionId,
      
      requestId: `permission-answer:${permissionId}:${input.reply}`,
      permissionId,
      reply: input.reply,
      ...(input.message ? { message: input.message } : {}),
    });
  } catch (error) {
    if (engineDidNotOwnIt(owner, error)) return null;
    throw mapAnswerError(error, "Permission", "PERMISSION_EXPIRED");
  }
  const decision = decisionFrom(
    await runtimeHistory.listHistoryObjects(sessionId, "list_permissions"),
    permissionId,
  );
  if (!decision)
    throw new AgentRuntimeError(
      "Permission response was not persisted.",
      "STORAGE_UNAVAILABLE",
      503,
    );
  if (
    input.reply === "always" &&
    typeof decision.metadata?.toolId === "string"
  )
    grantProjectTool(sessionId, decision.metadata.toolId, decision.id, decision.patterns);
  const session = projectSessionState(
    (await runtimeSessionControl.uiSnapshotAuthoritative(sessionId)).session as never,
  );
  logger.info(
    {
      sessionId,
      permissionId,
      reply: input.reply,
      resumed: receipt.resumed,
      replayed: receipt.replayed === true,
    },
    "[session-engine] permission answered",
  );
  return { decision, session };
}







export async function answerEngineInteraction(input: {
  sessionId: string;
  interactionId: string;
  reply: InteractionReply;
}): Promise<AgentInteraction | null> {
  const { sessionId, interactionId } = input;
  const previous = interactionFrom(
    await runtimeHistory.listHistoryObjects(sessionId, "list_interactions"),
    interactionId,
  );
  const marked =
    previous === undefined ? undefined : previous.engine === "rust";
  const owner = answerOwner(marked);
  if (owner === "node") return null;
  if (owner === "unknown" && !(await sessionEngineEnabled()))
    throw new AgentRuntimeError(
      "The Rust session engine this pending form belongs to is not available.",
      "SESSION_ENGINE_UNAVAILABLE",
      503,
    );
  if (previous && previous.status !== "pending") {
    if (JSON.stringify(previous.response) === JSON.stringify(input.reply))
      return previous;
    throw new AgentRuntimeError(
      "The interaction was already resolved or cancelled.",
      "INTERACTION_CONFLICT",
      409,
    );
  }
  let receipt: Awaited<ReturnType<typeof runtimeSessionControl.sessionAnswerInteraction>>;
  try {
    receipt = await runtimeSessionControl.sessionAnswerInteraction({
      sessionId,
      requestId: `interaction-answer:${interactionId}:${input.reply.revision}:${input.reply.action}`,
      interactionId,
      revision: input.reply.revision,
      reply: input.reply as unknown as Record<string, unknown>,
    });
  } catch (error) {
    if (engineDidNotOwnIt(owner, error)) return null;
    throw mapAnswerError(error, "Interaction", "INTERACTION_EXPIRED");
  }
  const interaction = interactionFrom(
    await runtimeHistory.listHistoryObjects(sessionId, "list_interactions"),
    interactionId,
  );
  if (!interaction)
    throw new AgentRuntimeError(
      "Interaction response was not persisted.",
      "STORAGE_UNAVAILABLE",
      503,
    );
  logger.info(
    {
      sessionId,
      interactionId,
      action: input.reply.action,
      resumed: receipt.resumed,
      replayed: receipt.replayed === true,
    },
    "[session-engine] interaction answered",
  );
  return interaction;
}


function mapAnswerError(
  error: unknown,
  subject: string,
  expiredCode: string,
): AgentRuntimeError {
  const mapped = toRuntimeError(error);
  if (mapped.code === "PERMISSION_NOT_PENDING" || mapped.code === "INTERACTION_NOT_PENDING")
    return new AgentRuntimeError(
      `${subject} is no longer waiting for an answer.`,
      expiredCode,
      409,
    );
  if (mapped.code === "REQUEST_CONFLICT")
    return new AgentRuntimeError(
      `${subject} was already answered differently.`,
      `${subject.toUpperCase()}_CONFLICT`,
      409,
    );
  if (mapped.code === "STALE_REVISION")
    return new AgentRuntimeError(
      "The form is stale. Reload it before submitting.",
      `${subject.toUpperCase()}_CONFLICT`,
      409,
    );
  return mapped;
}
