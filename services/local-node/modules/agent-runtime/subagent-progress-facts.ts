import type { AgentRun, AgentRuntimeMessage, ToolCallRecord } from "./contracts.js";
import type { AgentRuntimeStore } from "./session-store.js";
import { logger } from "../../infrastructure/runtime/logger.js";











export interface SubagentProgressFacts {
  
  runs: number;
  lastRunStatus: string | null;
  tools: { total: number; completed: number; failed: number; blocked: number };
  
  failedTools: Array<{ tool: string; error: string }>;
  
  writtenPaths: string[];
  
  lastText: { text: string; partial: boolean } | null;
}

export const SUBAGENT_FACT_FAILED_TOOLS = 5;
export const SUBAGENT_FACT_WRITE_PATHS = 20;
export const SUBAGENT_FACT_ERROR_CHARS = 200;
export const SUBAGENT_FACT_TEXT_CHARS = 400;

const SUCCEEDED = new Set(["completed", "compacted"]);
const FAILED = new Set(["failed", "denied"]);
const BLOCKED = new Set(["blocked", "cancelled"]);
const WRITE_TOOLS = new Set(["file.write", "file.delete", "file.edit", "file.multi_edit"]);

type FactsSource = Pick<
  AgentRuntimeStore,
  "listRuns" | "listRunToolCalls" | "listMessages"
>;

const excerpt = (value: string, limit: number): string =>
  value.length <= limit ? value : `${value.slice(0, limit)}…`;

function read<T>(work: () => T, fallback: T, childSessionId: string, label: string): T {
  try {
    return work();
  } catch (err) {
    
    logger.warn(
      { childSessionId, source: label, err },
      "[subagent-progress-facts] source unavailable",
    );
    return fallback;
  }
}

function writtenPathsFrom(call: ToolCallRecord): string[] {
  const args = call.inputRef as { path?: unknown; file_path?: unknown } | null;
  if (call.toolId === "file.edit" || call.toolId === "file.multi_edit") {
    if ((call.outputRef as { changed?: boolean } | null)?.changed === false) return [];
    return typeof args?.file_path === "string" ? [args.file_path] : [];
  }
  if (typeof args?.path === "string") return [args.path];
  return [];
}






export function readSubagentProgressFacts(
  childSessionId: string,
  source: FactsSource,
): SubagentProgressFacts | null {
  const runs = read(() => source.listRuns(childSessionId), [] as AgentRun[], childSessionId, "runs");
  const calls: ToolCallRecord[] = [];
  for (const run of runs) {
    if (typeof run.id !== "string") continue;
    calls.push(...read(() => source.listRunToolCalls(run.id), [] as ToolCallRecord[], childSessionId, "toolCalls"));
  }
  const messages = read(
    () => source.listMessages(childSessionId),
    [] as AgentRuntimeMessage[],
    childSessionId,
    "messages",
  );
  
  calls.sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));

  let completed = 0;
  let failed = 0;
  let blocked = 0;
  const failures: Array<{ tool: string; error: string }> = [];
  const paths = new Set<string>();
  for (const call of calls) {
    if (SUCCEEDED.has(call.status)) completed++;
    else if (FAILED.has(call.status)) failed++;
    else if (BLOCKED.has(call.status)) blocked++;
    if (FAILED.has(call.status) || BLOCKED.has(call.status))
      failures.push({
        tool: call.toolId,
        error: excerpt(call.error ?? call.outputSummary ?? call.status, SUBAGENT_FACT_ERROR_CHARS),
      });
    if (SUCCEEDED.has(call.status) && WRITE_TOOLS.has(call.toolId))
      for (const path of writtenPathsFrom(call)) paths.add(path);
  }

  let lastText: SubagentProgressFacts["lastText"] = null;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== "assistant" || !message.content.trim()) continue;
    lastText = {
      text: excerpt(message.content.trim(), SUBAGENT_FACT_TEXT_CHARS),
      partial: message.metadata?.partial === true,
    };
    break;
  }

  if (!runs.length && !calls.length && !lastText) return null;
  return {
    runs: runs.length,
    lastRunStatus: runs[0]?.status ?? null,
    tools: { total: calls.length, completed, failed, blocked },
    failedTools: failures.slice(-SUBAGENT_FACT_FAILED_TOOLS).reverse(),
    writtenPaths: [...paths].slice(0, SUBAGENT_FACT_WRITE_PATHS),
    lastText,
  };
}
