import {
  createGatewayStreamForSelection,
  resolveGatewaySelection,
} from "../../infrastructure/llm-runtime/gateway.js";
import { normalizeUsage } from "../../infrastructure/llm-runtime/usage.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import type { LlmGatewayRequest } from "../../infrastructure/llm-runtime/types.js";
import { finishAuxUsage, startAuxUsage } from "./auxiliary-usage.js";
import {
  MAX_COMMIT_MESSAGE_LEN,
  normalizeCommitMessage,
} from "./session-git-commit.js";
import {
  collectCommitMessageContext,
  type CommitMessageContext,
} from "./session-commit-message-context.js";
import {
  deterministicCommitTitle,
  mergeBatchAnswers,
  planCommitMessageBatches,
  renderBatchPrompt,
  stripReasoning,
  type CommitMessageBatch,
  type CommitMessageLocale,
} from "./session-commit-message-changelog.js";
import { resolvePromptLocale } from "../prompts/locale-infer.js";
import { AgentRuntimeError } from "./runtime-errors.js";





export const COMMIT_MESSAGE_TIMEOUT_MS = 120_000;

export const COMMIT_MESSAGE_CONCURRENCY = 4;




export const COMMIT_MESSAGE_BATCH_ATTEMPTS = 2;

export const COMMIT_MESSAGE_RETRY_DELAY_MS = 300;
const MAX_RAW_MESSAGE_CHARS = 32_000;






const MAX_BATCH_TOKENS = 8_192;

const MAX_REASON_CHARS = 160;
const USAGE_FIELDS = [
  "inputTokens",
  "promptTokens",
  "outputTokens",
  "completionTokens",
  "totalTokens",
  "reasoningTokens",
  "cachedInputTokens",
  "cacheWriteTokens",
] as const;





export type CommitMessageEvent =
  | { type: "delta"; text: string }
  | { type: "final"; message: string; warning?: string };

export interface CommitMessageGenerationInput {
  rootId?: string;
  
  branch?: string;
  
  includeUntracked?: boolean;
  model: string;
  
  locale?: "zh" | "en";
  
  timeoutMs?: number;
}

export interface CommitMessageGeneration {
  sessionId: string;
  model: string;
  locale: CommitMessageLocale;
  context: CommitMessageContext;
  selection: Awaited<ReturnType<typeof resolveGatewaySelection>>;
  batches: CommitMessageBatch[];
  
  timeoutMs: number;
}

type UsageTotal = Record<string, number>;

interface BatchOutcome {
  batch: CommitMessageBatch;
  text: string;
  usage?: UsageTotal;
  
  degraded: boolean;
  
  truncated: boolean;
  
  failure?: BatchFailure;
}

interface StreamOutcome {
  text: string;
  truncated: boolean;
  usage?: UsageTotal;
}


interface BatchFailure {
  timedOut: boolean;
  
  truncated: boolean;
  
  reason?: string;
}

type BatchAttempt =
  | { answered: true; outcome: StreamOutcome }
  | { answered: false; failure: BatchFailure };


function buildRequest(
  prepared: CommitMessageGeneration,
  batch: CommitMessageBatch,
  reasoningEffort: "none" | "low",
): LlmGatewayRequest {
  return {
    projectId: prepared.context.projectId,
    purpose: "commit-message",
    model: prepared.model,
    reasoningEffort,
    maxTokens: MAX_BATCH_TOKENS,
    messages: [
      {
        role: "user",
        content: renderBatchPrompt(batch, prepared.context, prepared.locale),
      },
    ],
  };
}






function batchReasoningEffort(
  selection: CommitMessageGeneration["selection"],
): "none" | "low" {
  const declared =
    selection.config.supportedReasoningEfforts ??
    selection.modelDef.supportedReasoningEfforts;
  return declared?.includes("none") ? "none" : "low";
}






function retryReasoningEffort(effort: "none" | "low"): "none" | "low" {
  return effort === "none" ? "low" : effort;
}

export async function prepareCommitMessageGeneration(
  sessionId: string,
  input: CommitMessageGenerationInput,
): Promise<CommitMessageGeneration> {
  const context =
    input.includeUntracked === undefined && input.branch === undefined
      ? await collectCommitMessageContext(sessionId, input.rootId)
      : await collectCommitMessageContext(
          sessionId,
          input.rootId,
          input.includeUntracked ?? true,
          input.branch,
        );
  const locale = resolvePromptLocale(
    input.locale,
    context.subjects.join("\n"),
  ) as CommitMessageLocale;
  const selection = await resolveGatewaySelection({
    projectId: context.projectId,
    purpose: "commit-message",
    model: input.model,
  });
  if (!selection.provider.supported)
    throw new AgentRuntimeError(
      "The selected API model is not available.",
      "GIT_MODEL_UNAVAILABLE",
      422,
    );
  return {
    sessionId,
    model: input.model,
    locale,
    context,
    selection,
    batches: planCommitMessageBatches(context.files),
    timeoutMs: Math.max(1, input.timeoutMs ?? COMMIT_MESSAGE_TIMEOUT_MS),
  };
}

function addUsage(total: UsageTotal | undefined, raw: unknown): UsageTotal | undefined {
  if (!raw || typeof raw !== "object") return total;
  const record = raw as Record<string, unknown>;
  const next = total ?? {};
  for (const field of USAGE_FIELDS) {
    const value = record[field];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    next[field] = (next[field] ?? 0) + value;
  }
  const requests = record.providerRequestCount;
  next.providerRequestCount = (next.providerRequestCount ?? 0) + (typeof requests === "number" ? requests : 1);
  return next;
}


function abortRejection(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}





async function completeBatch(
  request: LlmGatewayRequest,
  selection: CommitMessageGeneration["selection"],
  signal: AbortSignal,
  onDelta?: (text: string) => void,
): Promise<StreamOutcome> {
  const aborted = abortRejection(signal);
  const result = await Promise.race([
    createGatewayStreamForSelection(request, selection, signal),
    aborted,
  ]);
  const events = result.fullStream[Symbol.asyncIterator]();
  let text = "";
  let truncated = false;
  let usage: UsageTotal | undefined;
  try {
    for (;;) {
      const next = await Promise.race([events.next(), aborted]);
      if (next.done) break;
      const event = next.value;
      signal.throwIfAborted();
      if (event.type === "text-delta") {
        text += event.text;
        if (text.length > MAX_RAW_MESSAGE_CHARS)
          throw new AgentRuntimeError(
            "Generated commit message is too long.",
            "GIT_COMMIT_MESSAGE_TOO_LONG",
            422,
          );
        onDelta?.(event.text);
        continue;
      }
      if (event.type === "finish") {
        usage = addUsage(
          usage,
          normalizeUsage(event.totalUsage, { source: "native" }),
        );
        truncated = event.finishReason === "length";
        continue;
      }
      if (event.type === "error") throw event.error;
      if (event.type === "abort")
        throw new DOMException("Generation cancelled.", "AbortError");
    }
  } finally {
    void events.return?.();
  }
  signal.throwIfAborted();
  return { text, truncated, usage };
}


function completeLines(text: string): string {
  const end = text.lastIndexOf("\n");
  return end === -1 ? "" : text.slice(0, end + 1);
}

async function runBatch(
  prepared: CommitMessageGeneration,
  batch: CommitMessageBatch,
  signal?: AbortSignal,
  onDelta?: (text: string) => void,
): Promise<BatchOutcome> {
  const firstEffort = batchReasoningEffort(prepared.selection);
  let failure: BatchFailure | undefined;
  for (
    let attempt = 1;
    attempt <= COMMIT_MESSAGE_BATCH_ATTEMPTS;
    attempt += 1
  ) {
    const result = await attemptBatch(
      prepared,
      batch,
      attempt === 1 ? firstEffort : retryReasoningEffort(firstEffort),
      signal,
      
      attempt === 1 ? onDelta : undefined,
    );
    if (result.answered) {
      const text = result.outcome.truncated
        ? completeLines(result.outcome.text)
        : result.outcome.text;
      
      if (!text.trim() && attempt < COMMIT_MESSAGE_BATCH_ATTEMPTS) {
        failure = { timedOut: false, truncated: result.outcome.truncated };
        await retryDelay(signal);
        continue;
      }
      return {
        batch,
        text,
        usage: result.outcome.usage,
        degraded: result.outcome.truncated,
        truncated: result.outcome.truncated,
      };
    }
    failure = result.failure;
    
    if (result.failure.timedOut) break;
    if (attempt < COMMIT_MESSAGE_BATCH_ATTEMPTS) await retryDelay(signal);
  }
  logger.warn(
    {
      sessionId: prepared.sessionId,
      batch: batch.index,
      batches: batch.count,
      files: batch.files.length,
      timedOut: failure?.timedOut === true,
      truncated: failure?.truncated === true,
      error: failure?.reason,
    },
    "Commit message batch produced no answer; grounded summary filled in",
  );
  return {
    batch,
    text: "",
    degraded: true,
    truncated: failure?.truncated === true,
    ...(failure ? { failure } : {}),
  };
}





async function attemptBatch(
  prepared: CommitMessageGeneration,
  batch: CommitMessageBatch,
  reasoningEffort: "none" | "low",
  signal?: AbortSignal,
  onDelta?: (text: string) => void,
): Promise<BatchAttempt> {
  
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      controller.abort(
        new DOMException("Commit message batch timed out.", "TimeoutError"),
      );
    },
    prepared.timeoutMs,
  );
  const forward = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", forward, { once: true });
  try {
    return {
      answered: true,
      outcome: await completeBatch(
        buildRequest(prepared, batch, reasoningEffort),
        prepared.selection,
        controller.signal,
        onDelta,
      ),
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      answered: false,
      failure: { timedOut, truncated: false, ...failureReason(error) },
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }
}


function failureReason(error: unknown): { reason?: string } {
  const message = error instanceof Error ? error.message : String(error);
  const reason = message.replace(/\s+/g, " ").trim().slice(0, MAX_REASON_CHARS);
  return reason ? { reason } : {};
}


async function retryDelay(signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, COMMIT_MESSAGE_RETRY_DELAY_MS);
  });
  signal?.throwIfAborted();
}


async function runBatches(
  prepared: CommitMessageGeneration,
  onUsage: (usage: UsageTotal | undefined) => void,
  signal?: AbortSignal,
  onDelta?: (text: string) => void,
): Promise<BatchOutcome[]> {
  const outcomes: BatchOutcome[] = new Array(prepared.batches.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next;
      next += 1;
      const batch = prepared.batches[index];
      if (!batch) return;
      const outcome = await runBatch(
        prepared,
        batch,
        signal,
        batch.index === 1 ? onDelta : undefined,
      );
      onUsage(outcome.usage);
      outcomes[index] = outcome;
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(COMMIT_MESSAGE_CONCURRENCY, prepared.batches.length) },
      worker,
    ),
  );
  return outcomes;
}

function answerTitle(text: string): string {
  return normalizeCommitMessage(stripReasoning(text)).split(/\r?\n/, 1)[0] ?? "";
}


interface DegradedNotes {
  
  affected: number;
  total: number;
  reason?: string;
  timedOut: boolean;
  truncated: boolean;
}

function degradedWarning(
  locale: CommitMessageLocale,
  notes: DegradedNotes,
): string {
  const cause = notes.timedOut
    ? locale === "zh"
      ? "请求超时"
      : "the request timed out"
    : (notes.reason ??
      (notes.truncated
        ? locale === "zh"
          ? "输出被长度上限截断"
          : "the output token limit was reached"
        : undefined));
  
  if (!cause)
    return locale === "zh"
      ? "模型未能完成生成，已按变更范围生成摘要，请检查后修改。"
      : "The model did not finish, so this message summarizes the changed files by area. Review it before committing.";
  if (locale === "zh")
    return notes.affected >= notes.total
      ? `模型生成未完成（${cause}），已按变更范围生成摘要，请检查后修改。`
      : `有 ${notes.affected}/${notes.total} 批文件生成未完成（${cause}），已按变更范围补齐摘要，请检查后修改。`;
  if (notes.affected >= notes.total)
    return `The model did not finish (${cause}), so this message summarizes the changed files by area. Review it before committing.`;
  return `${notes.affected} of ${notes.total} batches did not finish (${cause}); those areas were summarized from the changed files. Review it before committing.`;
}






const OPEN_REASONING = /<think(?:ing)?(?:\s[^>]*)?>/i;
const CLOSE_REASONING = /<\/think(?:ing)?>/i;

const PARTIAL_TAG = /<\/?[a-z]*$/i;

function createAnswerPreview(
  emit: (text: string) => void,
): (chunk: string) => void {
  let buffer = "";
  let thinking = false;
  const held = () => PARTIAL_TAG.exec(buffer)?.[0].length ?? 0;
  return (chunk) => {
    buffer += chunk;
    for (;;) {
      if (thinking) {
        const close = CLOSE_REASONING.exec(buffer);
        if (!close) {
          buffer = buffer.slice(buffer.length - held());
          return;
        }
        buffer = buffer.slice(close.index + close[0].length);
        thinking = false;
        continue;
      }
      const open = OPEN_REASONING.exec(buffer);
      if (!open) {
        const keep = held();
        if (buffer.length > keep) emit(buffer.slice(0, buffer.length - keep));
        buffer = buffer.slice(buffer.length - keep);
        return;
      }
      if (open.index > 0) emit(buffer.slice(0, open.index));
      buffer = buffer.slice(open.index + open[0].length);
      thinking = true;
    }
  };
}






function createEventQueue() {
  const queued: CommitMessageEvent[] = [];
  let resume: (() => void) | undefined;
  let closed = false;
  const wake = () => {
    const waiting = resume;
    resume = undefined;
    waiting?.();
  };
  return {
    push(event: CommitMessageEvent): void {
      if (closed) return;
      queued.push(event);
      wake();
    },
    close(): void {
      closed = true;
      wake();
    },
    async *drain(): AsyncGenerator<CommitMessageEvent> {
      for (;;) {
        while (queued.length) yield queued.shift()!;
        if (closed) return;
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
      }
    },
  };
}

export async function* streamSessionCommitMessage(
  prepared: CommitMessageGeneration,
  signal?: AbortSignal,
): AsyncGenerator<CommitMessageEvent> {
  const usageId = startAuxUsage(prepared.sessionId, "git-commit-message");
  let usage: UsageTotal | undefined;
  
  const preview = createEventQueue();
  const emitPreview = createAnswerPreview((text) =>
    preview.push({ type: "delta", text }),
  );
  try {
    signal?.throwIfAborted();
    const running = runBatches(
      prepared,
      (batchUsage) => {
        usage = addUsage(usage, batchUsage);
      },
      signal,
      emitPreview,
    );
    
    const settled = running.finally(() => preview.close());
    void settled.catch(() => {});
    yield* preview.drain();
    const outcomes = await settled;
    const title = outcomes.map((outcome) => answerTitle(outcome.text)).find(Boolean) ?? "";
    const failures = outcomes.flatMap((outcome) =>
      outcome.failure ? [outcome.failure] : [],
    );
    const incomplete = outcomes.filter((outcome) => outcome.degraded);
    yield {
      type: "final",
      message: mergeBatchAnswers(outcomes, {
        title: title || deterministicCommitTitle(prepared.context, prepared.locale),
        locale: prepared.locale,
        maxChars: MAX_COMMIT_MESSAGE_LEN,
      }),
      ...(!title || incomplete.length > 0
        ? {
            warning: degradedWarning(prepared.locale, {
              affected: incomplete.length,
              total: outcomes.length,
              ...(failures[0]?.reason ? { reason: failures[0].reason } : {}),
              timedOut: failures.some((failure) => failure.timedOut),
              truncated: incomplete.some((outcome) => outcome.truncated),
            }),
          }
        : {}),
    };
  } finally {
    finishAuxUsage(usageId, usage && { ...usage, source: "native", modelId: prepared.selection.modelId });
  }
}
