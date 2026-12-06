import { randomUUID } from "node:crypto";
import { logger } from "../../../infrastructure/runtime/logger.js";
import { RuntimeSidecarError } from "../../../infrastructure/runtime/ipc/sidecar-client.js";
import { runtimeClient } from "../../../infrastructure/runtime/ipc/sidecar-connection.js";
import { decodeSidecarJson, encodeSidecarJson } from "../../../infrastructure/runtime/ipc/sidecar-json.js";
import { executeControlCommand } from './control-commands.js';
import { readHistoryList } from './history-pages.js';
import { appendHistoryPayload } from './history-upload.js';
import { boundHistoryEntity, HISTORY_ENTITY_BUDGET } from './history-entity-budget.js';
import { sessionEntityBudget } from './history-entity-assets.js';
import type { AgentSession } from "../contracts.js";

export { runtimeClient };
export { decodeSidecarJson as decode };

export async function patchRuntime(
  sessionId: string,
  operation: string,
  payload: unknown,
  requestId: string = randomUUID(),
) {
  const client = runtimeClient();
  return decodeSidecarJson<Record<string, unknown>>((await executeControlCommand(client, { sessionId, requestId, operation, payload })).stateJson);
}


export async function markAuxiliaryUsageActivity(sessionId: string, usageId: string): Promise<void> {
  await patchRuntime(sessionId, "session_patch", {
    patch: { sessionMetadata: { lastAuxiliaryUsageId: usageId } },
  });
}

export async function seedSession(session: AgentSession): Promise<void> {
  await runtimeClient().seedUi(
    session.id,
    encodeSidecarJson(session),
  );
}
export async function persistEntity(
  sessionId: string,
  kind: string,
  value: unknown,
  projectId?: string,
): Promise<void> {
  const bounded =
    Buffer.byteLength(JSON.stringify([kind, value, []])) > HISTORY_ENTITY_BUDGET
      ? await boundHistoryEntity(sessionEntityBudget(sessionId, projectId), kind, value)
      : value;
  await appendHistoryPayload(runtimeClient(), sessionId, randomUUID(), { objects: [{ kind, value: bounded }] });
}







export async function persistWorkDelta(
  sessionId: string,
  workId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await runtimeClient().historyCommand({
    sessionId,
    requestId: randomUUID(),
    operation: "work_delta",
    payload: { workId, patch },
  });
}

export const WORK_ANCHOR_REQUIRED = "WORK_ANCHOR_REQUIRED";

export function isWorkAnchorRequired(error: unknown): boolean {
  return error instanceof RuntimeSidecarError && error.code === WORK_ANCHOR_REQUIRED;
}








export async function persistWorkChange(
  sessionId: string,
  kind: string,
  record: { id: string },
  patch: Record<string, unknown>,
  projectId?: string,
): Promise<void> {
  try {
    await persistWorkDelta(sessionId, record.id, patch);
  } catch (error) {
    if (!isWorkAnchorRequired(error)) throw error;
    logger.warn(
      { sessionId, kind, id: record.id },
      "Work delta anchor saturated; publishing the whole record",
    );
    await persistEntity(sessionId, `runtime.${kind}`, { ...record, sessionId }, projectId);
  }
}
export async function listEntities<T>(
  sessionId: string,
  operation: string,
): Promise<T[]> {
  return readHistoryList<T>(runtimeClient(), sessionId, operation);
}
