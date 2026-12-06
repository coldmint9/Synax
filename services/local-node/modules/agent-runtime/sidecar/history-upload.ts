import { logger } from "../../../infrastructure/runtime/logger.js";
import { createHash } from "node:crypto";
import type { RuntimeSidecarClient } from "./sidecar-client.js";


export const HISTORY_ENTITY_TOO_LARGE = "HISTORY_ENTITY_TOO_LARGE";

export const HISTORY_OBJECT_BUDGET = 4 * 1024 * 1024;

const HISTORY_BATCH_BUDGET = 8 * 1024 * 1024;








export class HistoryEntityTooLargeError extends Error {
  readonly code = HISTORY_ENTITY_TOO_LARGE;
  readonly kind: string;
  readonly entityId: string | undefined;
  readonly bytes: number;
  readonly limit: number;
  constructor(input: { kind: string; entityId?: string; bytes: number; limit: number; scope: "object" | "batch" }) {
    const where = input.scope === "object" ? "4 MiB storage object budget" : "8 MiB object batch budget";
    const identity = [`kind=${input.kind}`, input.entityId ? `id=${input.entityId}` : undefined, `bytes=${input.bytes}`, `limit=${input.limit}`]
      .filter(Boolean)
      .join(", ");
    super(`History entity exceeds the ${where} (${identity}).`);
    this.name = "HistoryEntityTooLargeError";
    this.kind = input.kind;
    this.entityId = input.entityId;
    this.bytes = input.bytes;
    this.limit = input.limit;
  }
}

function entityIdOf(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}









export async function appendHistoryPayload(client: RuntimeSidecarClient, sessionId: string, requestId: string,
  payload: { objects: Array<{ kind: string; value: unknown }>; ifAbsent?: boolean },
): Promise<Uint8Array> {
  for (const object of payload.objects) {
    const bytes = Buffer.byteLength(JSON.stringify([object.kind, object.value, []]));
    if (bytes > HISTORY_OBJECT_BUDGET) {
      const error = new HistoryEntityTooLargeError({
        kind: object.kind, entityId: entityIdOf(object.value), bytes, limit: HISTORY_OBJECT_BUDGET, scope: "object",
      });
      logger.error({ sessionId, kind: object.kind, entityId: error.entityId, bytes }, error.message);
      throw error;
    }
  }
  const bytes = Buffer.from(JSON.stringify(payload));
  if (bytes.length <= 768 * 1024) return client.historyCommand({ sessionId, requestId, operation: "append_entities", payload });
  if (bytes.length > HISTORY_BATCH_BUDGET) {
    const largest = payload.objects.reduce((worst, object) => {
      const size = Buffer.byteLength(JSON.stringify([object.kind, object.value, []]));
      return size > worst.bytes ? { kind: object.kind, id: entityIdOf(object.value), bytes: size } : worst;
    }, { kind: payload.objects[0]?.kind ?? "unknown", id: undefined as string | undefined, bytes: 0 });
    const error = new HistoryEntityTooLargeError({
      kind: largest.kind, entityId: largest.id, bytes: bytes.length, limit: HISTORY_BATCH_BUDGET, scope: "batch",
    });
    logger.error({ sessionId, largest, bytes: bytes.length }, error.message);
    throw error;
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const blobId = `history-upload:${createHash("sha256").update(`${requestId}:${sha256}`).digest("hex")}`;
  const chunkSize = 192 * 1024;
  const total = Math.ceil(bytes.length / chunkSize);
  for (let index = 0; index < total; index++) {
    await client.historyCommand({ sessionId, requestId: `${blobId}:${index}`, operation: "put_blob_chunk",
      payload: { blobId, index, total, bytesHex: bytes.subarray(index * chunkSize, (index + 1) * chunkSize).toString("hex") } });
  }
  await client.historyCommand({ sessionId, requestId: `${blobId}:manifest`, operation: "put_blob_manifest",
    payload: { blobId, total, size: bytes.length, sha256 } });
  const result = await client.historyCommand({ sessionId, requestId, operation: "append_entities_blob", payload: { blobId, sha256 } });
  
  await client.historyCommand({ sessionId, requestId: `${blobId}:cleanup`, operation: "delete_blob", payload: { blobId } })
    .catch(error => logger.warn({ sessionId, blobId, error: String(error) }, "History upload staging cleanup failed"));
  return result;
}
