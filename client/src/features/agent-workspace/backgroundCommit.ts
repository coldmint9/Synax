import { create } from "zustand";
import {
  agentRuntimeApi,
  type SessionGitCommitResult,
} from "../../adapters/transport/agentRuntime";
import { useNotificationStore } from "../../shared/state/notificationStore";

export interface BackgroundCommitInput {
  sessionId: string;
  rootId?: string;
  rootName?: string;
  
  branchLabel: string;
  
  generateBranch?: string;
  
  commitBranchName?: string;
  push: boolean;
  includeUntracked: boolean;
  model: string;
  locale: "zh" | "en";
  onCommitted?: (result: SessionGitCommitResult) => void;
  
  onSettled?: () => void;
}

export type BackgroundCommitStage = "generate" | "commit" | "push";

const running = new Set<string>();


const usePushCounts = create<ReadonlyMap<string, number>>(() => new Map());

function repositoryKey(sessionId: string, rootId: string | undefined): string {
  return `${sessionId}\u0000${rootId ?? ""}`;
}

export function useBackgroundPushRunning(sessionId: string, rootId: string): boolean {
  const key = repositoryKey(sessionId, rootId);
  return usePushCounts(counts => counts.has(key));
}

function changePushCount(key: string, delta: 1 | -1): void {
  usePushCounts.setState(previous => {
    const next = new Map(previous);
    const count = (previous.get(key) ?? 0) + delta;
    if (count > 0) next.set(key, count);
    else next.delete(key);
    return next;
  }, true);
}

export function backgroundCommitKey(
  sessionId: string,
  rootId: string | undefined,
  branch: string,
): string {
  return `${repositoryKey(sessionId, rootId)}\u0000${branch}`;
}

export function isBackgroundCommitRunning(key: string): boolean {
  return running.has(key);
}

function firstLine(message: string): string {
  return message.trim().split(/\r?\n/, 1)[0] ?? "";
}

function reason(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isPushFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "GIT_PUSH_FAILED"
  );
}

async function generateMessage(input: BackgroundCommitInput): Promise<string> {
  let final: string | null = null;
  await agentRuntimeApi.streamCommitMessage(
    input.sessionId,
    {
      ...(input.rootId ? { rootId: input.rootId } : {}),
      ...(input.generateBranch ? { branch: input.generateBranch } : {}),
      model: input.model,
      locale: input.locale,
      ...(input.includeUntracked ? {} : { includeUntracked: false }),
    },
    (event) => {
      if (event.type === "final") final = event.message;
    },
    new AbortController().signal,
  );
  const message = (final ?? "").trim();
  if (!message) throw new Error(input.locale === "zh" ? "模型未返回提交信息" : "The model returned no commit message");
  return message;
}







export function startBackgroundCommit(input: BackgroundCommitInput): boolean {
  const key = backgroundCommitKey(input.sessionId, input.rootId, input.branchLabel);
  if (running.has(key)) return false;
  running.add(key);
  const repoKey = repositoryKey(input.sessionId, input.rootId);
  if (input.push) changePushCount(repoKey, 1);
  const zh = input.locale === "zh";
  const where = input.rootName ? `${input.rootName} · ${input.branchLabel}` : input.branchLabel;
  const notify = (type: "success" | "error" | "warning", message: string, detail?: string) =>
    useNotificationStore.getState().push({
      type,
      message,
      ...(detail ? { detail } : {}),
      duration: type === "success" ? 8000 : 12000,
    });
  const fail = (stage: BackgroundCommitStage, error: unknown) => {
    const label =
      stage === "generate"
        ? zh ? "提交信息生成失败，未提交，改动保持原样" : "Commit message generation failed; nothing was committed"
        : stage === "commit"
          ? zh ? "提交失败" : "Commit failed"
          : zh ? "已提交到本地，但推送失败" : "Committed locally, but the push failed";
    notify("error", `${label}（${where}）`, reason(error, label));
  };

  void (async () => {
    let message: string;
    try {
      message = await generateMessage(input);
    } catch (error) {
      fail("generate", error);
      return;
    }
    let result: SessionGitCommitResult;
    try {
      result = await agentRuntimeApi.commitSessionWorkspace(input.sessionId, {
        ...(input.rootId ? { rootId: input.rootId } : {}),
        message,
        ...(input.commitBranchName ? { branchName: input.commitBranchName } : {}),
        ...(input.push ? {} : { push: false }),
        ...(input.includeUntracked ? {} : { includeUntracked: false }),
      });
    } catch (error) {
      fail(isPushFailure(error) ? "push" : "commit", error);
      return;
    }
    const head = firstLine(result.message || message);
    const pushed = result.pushed === true;
    notify(
      "success",
      pushed
        ? zh ? `已提交并推送 ${result.branch || input.branchLabel}` : `Committed and pushed ${result.branch || input.branchLabel}`
        : zh ? `已在本地提交 ${result.branch || input.branchLabel}` : `Committed ${result.branch || input.branchLabel} locally`,
      head,
    );
    input.onCommitted?.(result);
  })()
    .catch((error) => fail("commit", error))
    .finally(() => {
      running.delete(key);
      if (input.push) changePushCount(repoKey, -1);
      input.onSettled?.();
    });
  return true;
}
