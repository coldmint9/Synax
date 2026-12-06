import type {
  MergeRequest,
  MergeStatus,
} from "../../../../services/local-node/modules/git-mr/contracts";
export const statusLabels: Record<MergeStatus, string> = {
  draft: "草稿",
  preparing: "准备中",
  conflicted: "有冲突",
  ready: "待合并",
  applying: "更新目标中",
  merged: "已合并",
  noop: "无需合并",
  cancelled: "已取消",
  failed: "失败",
  interrupted: "已中断",
};
export const isTerminal = (status: MergeStatus) =>
  ["merged", "noop", "cancelled"].includes(status);
export const isRunning = (status: MergeStatus) =>
  ["preparing", "applying"].includes(status);
export function canFinalize(mr: MergeRequest): boolean {
  return mr.status === "ready" && !!mr.candidateTree;
}
