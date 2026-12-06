import { createHash } from "node:crypto";
import { checkpointMessages, contextInputBudget, type ContextBudget } from "./context-checkpoint.js";
import { contextCompactionTimeoutMs, shouldCompactContext } from "./context-compaction-policy.js";
import { readCheckpointHead, recoverCheckpointHead, runSessionCheckpoint, type CheckpointHead, type ManualCheckpointRun } from "./checkpoint-service.js";
import { agentRuntimeStore } from "./session-store.js";
import { measuredTokenScale } from "./measured-context-usage.js";
import type { AgentRuntimeMessage } from "./contracts.js";
import { measureContextPrompt, measureWireBytes, type WireUsage } from "./context-measure.js";
import { applyMediaBudget } from "./context-media-budget.js";
import { DEFAULT_MAX_REQUEST_BYTES, mediaBudgetBytes } from "./context-payload-budget.js";
import { readHistoryTail } from "./history-tail.js";
import { readInheritedPrimaryPrefix, type InheritedPrimaryPrefix } from "./side-chat-inherited-context.js";
import { linkedSideChatBase } from "./side-chat-contract.js";
import { logger } from "../../infrastructure/runtime/logger.js";

export interface CheckpointProjection {
  prompt: unknown[];
  tokens: number;
  originalTokens: number;
  compacted: boolean;
  

  degraded?: boolean;
  

  bytes?: WireUsage;
  
  media?: { kept: number; omitted: number };
}

type Input = {
  sessionId: string; projectId: string; model?: string; modelRef?: string; budget: ContextBudget;
  systemPrompt: string; tools: unknown[]; force?: boolean; signal?: AbortSignal;
  
  maxRequestBytes?: number;
  ownerId?: string;
  manual?: ManualCheckpointRun;
  resolve(message: AgentRuntimeMessage): Promise<unknown[]>;
};

type FailedCompaction = { key: string; failedAt: number };
const failedCandidates = new Map<string, FailedCompaction>();
const MAX_SESSIONS = 128;

const COMPACTION_FAILURE_COOLDOWN_MS = 120_000;



function measure(input: Input, prompt: unknown[]): Promise<number> {
  return measureContextPrompt({
    sessionId: input.sessionId, systemPrompt: input.systemPrompt, tools: input.tools,
    prompt, signal: input.signal,
  });
}

function readTail(input: Input, head: CheckpointHead, fromRevision: number, remaining: number) {
  return readHistoryTail({
    sessionId: input.sessionId, throughRevision: head.revision, generation: head.generation,
    fromRevision, tokenBudget: Math.max(0, remaining), resolve: input.resolve, signal: input.signal,
  });
}

function readNewestTail(input: Input, head: CheckpointHead, remaining: number) {
  return readHistoryTail({
    sessionId: input.sessionId, throughRevision: head.revision, generation: head.generation,
    fromRevision: head.checkpoint?.throughRevision ?? 0, tokenBudget: Math.max(0, remaining),
    fromEnd: true, resolve: input.resolve, signal: input.signal,
  });
}

function roleOf(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const role = (value as { role?: unknown }).role;
  return typeof role === "string" ? role : undefined;
}



function dropLeadingTurn(prompt: unknown[]): unknown[] {
  const boundary = prompt.findIndex((value, index) => index > 0 && roleOf(value) === "user");
  return boundary > 0 ? prompt.slice(boundary) : prompt;
}






async function inheritedPrefix(input: Input, budget: number, fixed: number): Promise<InheritedPrimaryPrefix | null> {
  const session = agentRuntimeStore.tryGetSession(input.sessionId);
  const base = session ? linkedSideChatBase(session) : null;
  if (!base) return null;
  return readInheritedPrimaryPrefix({
    sessionId: input.sessionId, base, budget, fixedTokens: fixed,
    measure: prompt => measure(input, prompt), resolve: input.resolve, signal: input.signal,
  });
}













export async function prepareCheckpointContext(input: Input): Promise<CheckpointProjection> {
  const projection = await projectCheckpointContext(input);
  const limit = input.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const bytes = measureWireBytes({
    systemPrompt: input.systemPrompt,
    tools: input.tools,
    prompt: projection.prompt,
  });
  
  if (bytes.total <= limit * 0.8) return { ...projection, bytes };
  const trimmed = applyMediaBudget(projection.prompt, { maxMediaBytes: mediaBudgetBytes(limit) });
  if (!trimmed.omitted) return { ...projection, bytes };
  logger.warn({ sessionId: input.sessionId, payloadBytes: bytes.total, limit,
    mediaBytes: bytes.media, kept: trimmed.kept, omitted: trimmed.omitted },
    "Context exceeds the request byte budget; older attachments were reduced to references");
  return {
    ...projection,
    prompt: trimmed.prompt,
    bytes: measureWireBytes({ systemPrompt: input.systemPrompt, tools: input.tools, prompt: trimmed.prompt }),
    media: { kept: trimmed.kept, omitted: trimmed.omitted },
  };
}

async function projectCheckpointContext(input: Input): Promise<Omit<CheckpointProjection, "bytes">> {
  const budget = contextInputBudget(input.budget);
  
  const [loadedHead, fixed] = await Promise.all([
    readCheckpointHead(input.sessionId).then((head) =>
      head.active?.status === "running" ? recoverCheckpointHead(input.sessionId) : head,
    ),
    measure(input, []),
  ]);
  const head = loadedHead;
  if (fixed > budget) throw new Error(`context_blocked: required instructions and tool schemas (${fixed}) exceed input budget (${budget})`);
  
  const inherited = await inheritedPrefix(input, budget, fixed);
  const inheritedPrompt = inherited ? [...checkpointMessages(inherited.checkpoint), ...inherited.prompt] : [];
  const summary = checkpointMessages(head.checkpoint);
  const previous = [...inheritedPrompt, ...summary];
  const baseTokens = previous.length ? await measure(input, previous) : fixed;
  const before = await readTail(input, head, head.checkpoint?.throughRevision ?? 0, budget - baseTokens);
  const originalPrompt = before.overflow ? [] : [...previous, ...before.prompt];
  
  const originalTokens = before.overflow
    ? budget + 1
    : before.prompt.length
      ? await measure(input, originalPrompt)
      : baseTokens;
  
  const degraded = async (): Promise<CheckpointProjection> => {
    const tail = await readNewestTail(input, head, budget - baseTokens);
    let prompt = [...previous, ...tail.prompt];
    let tokens = await measure(input, prompt);
    
    if (tokens > budget && summary.length) {
      prompt = [...inheritedPrompt, ...tail.prompt];
      tokens = await measure(input, prompt);
    }
    for (let attempt = 0; tokens > budget && attempt < 32; attempt++) {
      const next = dropLeadingTurn(prompt);
      if (next.length === prompt.length) break;
      prompt = next;
      tokens = await measure(input, prompt);
    }
    if (tokens > budget)
      throw new Error(`context_blocked: required context does not fit input budget (${budget}); no valid checkpoint available`);
    logger.warn(
      { sessionId: input.sessionId, tokens, budget, truncated: tail.truncated },
      "Context compaction unavailable; projecting the newest turns that fit",
    );
    return { prompt, tokens, originalTokens, compacted: false, degraded: true };
  };
  const unchanged = async (): Promise<CheckpointProjection> => {
    if (before.overflow || originalTokens > budget) {
      if (input.force) throw new Error("context_blocked: compaction could not fit the full current context; original history retained");
      return degraded();
    }
    return { prompt: originalPrompt, tokens: originalTokens, originalTokens, compacted: false };
  };
  
  if (!shouldCompactContext({ originalTokens, inputBudget: budget, force: input.force,
    tokenScale: measuredTokenScale(agentRuntimeStore, input.sessionId) }))
    return unchanged();
  const recompact = Boolean(head.checkpoint && head.checkpoint.throughStepId === head.latestStepId && (input.force || originalTokens > budget));
  if (!head.latestStepId || head.throughRevision == null || head.checkpoint?.throughStepId === head.latestStepId && !recompact) return unchanged();
  
  const retryKey = createHash("sha256").update(JSON.stringify([
    head.checkpoint?.id ?? null, input.model, input.budget, input.systemPrompt, input.tools,
  ])).digest("hex");
  const previousFailure = failedCandidates.get(input.sessionId);
  if (!input.force && previousFailure?.key === retryKey && Date.now() - previousFailure.failedAt < COMPACTION_FAILURE_COOLDOWN_MS)
    return unchanged();
  
  const inheritedTokens = inheritedPrompt.length
    ? Math.max(0, await measure(input, inheritedPrompt) - fixed) : 0;
  const required = await readTail(input, head, head.throughRevision, budget - fixed - inheritedTokens);
  if (required.overflow) return unchanged();
  const requiredTokens = await measure(input, required.prompt);
  const summaryBudget = Math.min(12_000, Math.floor(budget * 0.2), budget - requiredTokens - inheritedTokens - 256);
  if (summaryBudget < 64) return unchanged();
  let candidate: CheckpointProjection | undefined;
  try {
    const checkpoint = await runSessionCheckpoint({
      sessionId: input.sessionId, projectId: input.projectId, model: input.model, modelRef: input.modelRef, head, signal: input.signal, ownerId: input.ownerId,
      recompact, manual: input.manual, timeoutMs: contextCompactionTimeoutMs(originalTokens),
      budget: { ...input.budget, outputReserve: Math.min(input.budget.outputReserve, summaryBudget + 2048, Math.floor(input.budget.contextLimit / 4)) }, summaryBudget,
      validate: async checkpoint => {
        
        const prompt = [...inheritedPrompt, ...checkpointMessages(checkpoint), ...required.prompt];
        const tokens = await measure(input, prompt);
        if (tokens > budget && input.force && (before.overflow || originalTokens > budget))
          throw new Error("context_blocked: the checkpoint and required history exceed the input budget; original history retained");
        if (tokens > budget || tokens >= originalTokens) return false;
        candidate = { prompt, tokens, originalTokens, compacted: true };
        return {
          ...(!before.overflow ? { originalTokens } : {}),
          compressedTokens: tokens,
          messageCount: prompt.length,
        };
      },
    });
    if (checkpoint && candidate) {
      failedCandidates.delete(input.sessionId);
      return candidate;
    }
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof Error && error.message.includes("COMPACTION_CONFIGURATION_CHANGED")) throw error;
    logger.warn({ sessionId: input.sessionId, error: error instanceof Error ? error.message : String(error) }, "Context checkpoint attempt failed; retained history unchanged");
    
    const latest = await readCheckpointHead(input.sessionId);
    if (input.force || latest.checkpoint?.id !== head.checkpoint?.id || latest.generation !== head.generation || latest.active?.status === "running") throw error;
  }
  failedCandidates.delete(input.sessionId);
  failedCandidates.set(input.sessionId, { key: retryKey, failedAt: Date.now() });
  if (failedCandidates.size > MAX_SESSIONS) failedCandidates.delete(failedCandidates.keys().next().value!);
  return unchanged();
}
