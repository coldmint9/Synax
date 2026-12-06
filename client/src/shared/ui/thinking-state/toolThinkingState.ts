import type { ThinkingStateId } from "./marks";

export type ToolChipAction = "edit" | "read" | "run" | "search" | "load" | "tool";

const FAILED = new Set(["failed", "denied", "cancelled", "interrupted"]);
const WAITING = new Set(["waiting_permission", "waiting_input", "queued"]);
const RUNNING = new Set(["running", "pending"]);





export function thinkingStateForTool(action: ToolChipAction, status: string): ThinkingStateId | null {
  if (FAILED.has(status)) return "error";
  if (WAITING.has(status)) return "wait";
  if (RUNNING.has(status)) {
    if (action === "edit") return "write";
    if (action === "read" || action === "search") return "read";
    return "act";
  }
  return null;
}

export function isThinkingStateLive(status: string): boolean {
  return RUNNING.has(status) || WAITING.has(status);
}
