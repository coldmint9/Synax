import { checkpointMessages, type ContextCheckpoint } from "./context-checkpoint.js";
import { readCheckpointHead, type CheckpointHead } from "./checkpoint-service.js";
import { readHistoryTail } from "./history-tail.js";
import type { AgentRuntimeMessage } from "./contracts.js";
import { logger } from "../../infrastructure/runtime/logger.js";






export interface InheritedPrimaryPrefix {
  
  checkpoint: ContextCheckpoint | null;
  
  prompt: unknown[];
}

export interface InheritedPrimaryInput {
  
  sessionId: string;
  
  base: { sessionId: string; revision: number };
  
  budget: number;
  
  fixedTokens: number;
  
  measure(prompt: unknown[]): Promise<number>;
  resolve(message: AgentRuntimeMessage): Promise<unknown[]>;
  signal?: AbortSignal;
}





const INHERITED_SHARE = 0.5;
const MIN_INHERITED_TOKENS = 256;

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}


function isStale(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "STALE_CURSOR" || /stale/i.test(detail(error));
}

async function withHead(
  input: InheritedPrimaryInput,
  head: CheckpointHead,
  share: number,
): Promise<InheritedPrimaryPrefix | null> {
  const { base } = input;
  
  const checkpoint = head.checkpoint && head.checkpoint.throughRevision <= base.revision
    ? head.checkpoint : null;
  const checkpointPrompt = checkpointMessages(checkpoint);
  const summaryTokens = checkpointPrompt.length
    ? Math.max(0, await input.measure(checkpointPrompt) - input.fixedTokens)
    : 0;
  const tailBudget = share - summaryTokens;
  if (tailBudget < MIN_INHERITED_TOKENS) return checkpoint ? { checkpoint, prompt: [] } : null;
  const tail = await readHistoryTail({
    sessionId: base.sessionId, throughRevision: base.revision, generation: head.generation,
    fromRevision: checkpoint?.throughRevision ?? 0, tokenBudget: tailBudget,
    resolve: input.resolve, signal: input.signal,
  });
  if (!tail.overflow) return { checkpoint, prompt: tail.prompt };
  
  if (checkpoint) return { checkpoint, prompt: [] };
  logger.warn({
    event: "side_chat.inherited_prefix_overflow",
    sessionId: input.sessionId, sourceSessionId: base.sessionId,
    revision: base.revision, budget: share,
  }, "Inherited primary prefix does not fit; the side chat continues on its own history");
  return null;
}









export async function readInheritedPrimaryPrefix(
  input: InheritedPrimaryInput,
): Promise<InheritedPrimaryPrefix | null> {
  const { base } = input;
  if (base.sessionId === input.sessionId || !Number.isSafeInteger(base.revision) || base.revision <= 0)
    return null;
  const share = Math.floor(input.budget * INHERITED_SHARE);
  if (share < MIN_INHERITED_TOKENS) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let head: CheckpointHead;
    try {
      head = await readCheckpointHead(base.sessionId);
    } catch (error) {
      input.signal?.throwIfAborted();
      logger.warn({
        event: "side_chat.inherited_primary_unavailable",
        sessionId: input.sessionId, sourceSessionId: base.sessionId, error: detail(error),
      }, "Side chat continues with its own history");
      return null;
    }
    try {
      return await withHead(input, head, share);
    } catch (error) {
      input.signal?.throwIfAborted();
      if (attempt === 0 && isStale(error)) continue;
      logger.warn({
        event: "side_chat.inherited_primary_read_failed",
        sessionId: input.sessionId, sourceSessionId: base.sessionId, error: detail(error),
      }, "Side chat continues with its own history");
      return null;
    }
  }
  return null;
}
