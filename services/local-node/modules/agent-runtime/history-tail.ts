import { randomUUID } from "node:crypto";
import { decode, runtimeClient } from "./sidecar/runtime-repository.js";
import { hydrateHistoryValues } from "./sidecar/history-pages.js";
import type { AgentRuntimeMessage } from "./contracts.js";

export interface HistoryTail {
  prompt: unknown[];
  tokens: number;
  

  overflow: boolean;
  

  truncated?: boolean;
}

export interface HistoryTailInput {
  sessionId: string;
  
  throughRevision: number;
  
  generation: number;
  fromRevision?: number;
  tokenBudget: number;
  

  fromEnd?: boolean;
  resolve(message: AgentRuntimeMessage): Promise<unknown[]>;
  signal?: AbortSignal;
}

async function command<T>(sessionId: string, operation: string, payload: unknown): Promise<T> {
  return decode<T>(await runtimeClient().historyCommand({ sessionId, requestId: randomUUID(), operation, payload }));
}









export async function readHistoryTail(input: HistoryTailInput): Promise<HistoryTail> {
  let cursor: unknown = null;
  const prompt: unknown[] = [];
  let tokens = 0;
  do {
    input.signal?.throwIfAborted();
    const page = await command<{
      items: AgentRuntimeMessage[]; tokens: number; cursor: unknown;
      overflow: boolean; truncated?: boolean;
    }>(
      input.sessionId, "context_prompt", {
        fromRevision: input.fromRevision ?? 0, throughRevision: input.throughRevision,
        generation: input.generation, cursor, fromEnd: input.fromEnd ?? false,
        tokenBudget: Math.max(0, input.tokenBudget - tokens),
      });
    if (page.overflow) return { prompt, tokens, overflow: true };
    for (const message of await hydrateHistoryValues(runtimeClient(), input.sessionId, page.items, true)) {
      input.signal?.throwIfAborted();
      prompt.push(...await input.resolve(message));
    }
    tokens += page.tokens;
    
    if (input.fromEnd) return { prompt, tokens, overflow: false, truncated: Boolean(page.truncated) };
    if (page.cursor && JSON.stringify(page.cursor) === JSON.stringify(cursor))
      throw new Error("context prompt cursor did not advance");
    cursor = page.cursor;
  } while (cursor);
  return { prompt, tokens, overflow: false };
}
