import type { GitWorktreeSummary } from "../../../packages/contracts/git-workspace.js";
export type { GitWorktreeSummary } from "../../../packages/contracts/git-workspace.js";

export interface GitWorktreePathPreview { path: string }
export interface GitWorktreeCleanupPreview {
  candidates: GitWorktreeSummary[];
  retained: { worktree: GitWorktreeSummary; reasons: string[] }[];
}
export interface GitWorktreeCleanupInput { rootId?: string; paths: string[] }
export interface GitWorktreeCleanupResult {
  path: string;
  branch: string | null;
  status: "removed" | "skipped" | "failed";
  reason?: string;
}
export interface GitWorktreeCleanupResponse { results: GitWorktreeCleanupResult[] }
export const MAX_WORKTREE_CLEANUP_PATHS = 100;


export const WORKTREE_DIRTY_REASON = "工作树包含未提交或未跟踪的修改";
export const MAX_WORKTREE_CHANGE_ENTRIES = 100;

export interface GitWorktreeChangeEntry { code: string; path: string }

export interface GitWorktreeChanges {
  path: string;
  entries: GitWorktreeChangeEntry[];
  total: number;
  truncated: boolean;
}

export function isTerminalWorktreeSession(status: unknown): boolean {
  return typeof status === "string" && ["completed", "failed", "cancelled", "interrupted"].includes(status);
}


export function cleanupReasons(worktree: GitWorktreeSummary): string[] {
  const reasons: string[] = [];
  if (worktree.primary) reasons.push("主工作树不可删除");
  if (worktree.locked) reasons.push("工作树已锁定");
  if (worktree.prunable) reasons.push("工作树目录缺失，需单独确认清理元数据");
  if (worktree.statusKnown !== true) reasons.push("无法确认 Git 状态");
  if (worktree.dirty) reasons.push(WORKTREE_DIRTY_REASON);
  if ((worktree.activeSessionCount ?? worktree.sessionCount) > 0) reasons.push("工作树仍被活跃会话占用");
  return reasons;
}

export function cleanupReason(worktree: GitWorktreeSummary): string | null {
  return cleanupReasons(worktree)[0] ?? null;
}
