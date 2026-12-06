import { useCallback, useRef, useState } from "react";
import { Check, CircleAlert, Info } from "@/shared/ui/icons";
import { ArrowDownToLine } from "lucide-react";
import { projectApi } from "../../adapters/transport/project";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import {
  Dialog,
  DialogBody,
  DialogFooter,
  DialogPanel,
  DialogTitle,
} from "../../shared/ui/ui/Dialog";
import { Button } from "../../shared/ui/ui/Button";
import type { GitSyncTarget } from "./gitSyncTarget";
import { announceGitSync } from "./gitSyncEvents";


interface SyncPreview {
  branch: string | null;
  upstream: string | null;
  behind: number;
  ahead: number;
  head: string;
  dirtyFiles: string[];
  commits: {
    id: string;
    subject: string;
    author: string;
    authoredAt: string;
  }[];
}

interface SyncResult {
  status: "up-to-date" | "fast-forward" | "merged" | "conflicted";
  upstream: string | null;
  behind: number;
  ahead: number;
  head: string;
  files: string[];
}

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatWhen(iso: string): string {
  const value = new Date(iso);
  return Number.isNaN(value.getTime()) ? "" : timeFormat.format(value);
}

function shortHead(head: string): string {
  return head ? head.slice(0, 7) : "—";
}








export function GitSyncDialog({
  target,
  onClose,
  onCompleted,
}: {
  target: GitSyncTarget;
  onClose: () => void;
  onCompleted?: (target: GitSyncTarget, result: SyncResult) => void;
}) {
  const [preview, setPreview] = useState<SyncPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SyncResult | null>(null);

  const targetKey =
    target.kind === "project"
      ? `project:${target.projectId}:${target.rootId ?? ""}`
      : `session:${target.sessionId}:${target.rootId ?? ""}`;
  const latestTarget = useRef(target);
  latestTarget.current = target;

  
  
  const attachPreview = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return undefined;
      let active = true;
      setLoading(true);
      setError("");
      setResult(null);
      setPreview(null);
      const current = latestTarget.current;
      const pending =
        current.kind === "project"
          ? projectApi.gitSyncPreview(current.projectId, current.rootId)
          : agentRuntimeApi.previewSessionGitSync(current.sessionId, current.rootId);
      void pending
        .then((value) => {
          if (active) setPreview(value as SyncPreview);
        })
        .catch((err: unknown) => {
          if (active) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
      };
      
    },
    [targetKey],
  );

  const behind = preview?.behind ?? 0;
  const ahead = preview?.ahead ?? 0;
  const dirty = preview?.dirtyFiles.length ?? 0;
  const diverged = behind > 0 && ahead > 0;
  const hasUpstream = Boolean(preview?.upstream);
  const strategy: "ff-only" | "merge" = diverged ? "merge" : "ff-only";
  const blocked = loading || busy || !hasUpstream || dirty > 0 || behind === 0;

  const confirm = async () => {
    if (!preview || blocked) return;
    setBusy(true);
    setError("");
    try {
      const input = {
        expectedHead: preview.head || undefined,
        strategy,
      };
      const value =
        target.kind === "project"
          ? await projectApi.gitSync(target.projectId, {
              ...input,
              rootId: target.rootId,
            })
          : await agentRuntimeApi.pullSessionBranch(target.sessionId, {
              ...input,
              rootId: target.rootId,
            });
      const next = value as SyncResult;
      setResult(next);
      announceGitSync(target.projectId);
      onCompleted?.(target, next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const title = result
    ? result.status === "conflicted"
      ? "需要手动处理冲突"
      : `已更新到 ${shortHead(result.head)}`
    : loading
      ? "检查远端更新"
      : blocked && dirty > 0
      ? "有未提交的改动"
      : !hasUpstream && preview
        ? "分支没有关联远端"
        : behind > 0
          ? `远端有 ${behind} 个新提交`
          : "已是最新";

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      dismissible={!busy}
      backdropClassName="backdrop-blur-[5px]"
    >
      <DialogPanel ref={attachPreview} className="max-w-lg">
        <DialogTitle>{title}</DialogTitle>
        <DialogBody className="flex flex-col gap-3 text-[12.5px]">
          {preview && (
            <p className="m-0 font-mono text-[11px] text-[var(--ui-subtle)]">
              {preview.branch ?? "HEAD"} ← {preview.upstream ?? "未关联远端"}
            </p>
          )}
          {loading && (
            <p className="m-0 text-[var(--ui-subtle)]">正在读取远端提交…</p>
          )}
          {error && (
            <p className="m-0 flex items-start gap-2 text-[11.5px] text-destructive">
              <CircleAlert size={13} className="mt-0.5 shrink-0" />
              <span className="break-words">{error}</span>
            </p>
          )}
          {preview && !hasUpstream && (
            <p className="m-0 flex items-start gap-2 text-[11.5px] text-[var(--ui-subtle)]">
              <Info size={13} className="mt-0.5 shrink-0" />
              <span>这个分支还没有上游分支，先推送一次即可建立关联。</span>
            </p>
          )}
          {dirty > 0 && (
            <p className="m-0 flex items-start gap-2 text-[11.5px] text-[var(--ui-warning)]">
              <CircleAlert size={13} className="mt-0.5 shrink-0" />
              <span>
                有 {dirty} 个未提交文件，更新会改写它们，先提交或转移改动。
              </span>
            </p>
          )}
          {preview && preview.commits.length > 0 && (
            <ul className="m-0 flex max-h-56 list-none flex-col overflow-y-auto rounded-xl border border-[var(--ui-line)] p-0">
              {preview.commits.map((commit) => (
                <li
                  key={commit.id}
                  className="flex items-center gap-3 border-b border-[var(--ui-line)] px-3 py-2 last:border-b-0"
                >
                  <code className="shrink-0 font-mono text-[10.5px] text-[var(--ui-subtle)]">
                    {commit.id.slice(0, 7)}
                  </code>
                  <span className="min-w-0 flex-1 truncate text-[12px]">
                    {commit.subject}
                  </span>
                  <span className="shrink-0 text-[10.5px] text-[var(--ui-subtle)]">
                    {commit.author}
                    {commit.authoredAt ? ` · ${formatWhen(commit.authoredAt)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {preview && behind > 0 && (
            <p className="m-0 flex items-start gap-2 text-[11px] text-[var(--ui-subtle)]">
              <Info size={12} className="mt-0.5 shrink-0" />
              <span>
                {diverged
                  ? `本地还有 ${ahead} 个未推送提交，会创建一个合并提交。`
                  : "快进更新，不会产生合并提交。"}
              </span>
            </p>
          )}
          {result && (
            <div className="flex items-start gap-2 rounded-xl bg-[var(--ui-panel-soft)] p-3">
              {result.status === "conflicted" ? (
                <CircleAlert
                  size={15}
                  className="mt-0.5 shrink-0 text-[var(--ui-warning)]"
                />
              ) : (
                <Check size={15} className="mt-0.5 shrink-0 text-[var(--theme-success)]" />
              )}
              <span className="text-[11.5px]">
                {result.status === "up-to-date" && "远端没有新提交。"}
                {result.status === "fast-forward" &&
                  `已快进 ${result.behind} 个提交。`}
                {result.status === "merged" && "已合并远端提交并生成合并提交。"}
                {result.status === "conflicted" &&
                  `有 ${result.files.length} 个文件冲突，解决后提交即可完成合并。`}
              </span>
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          {result ? (
            <Button variant="primary" onClick={onClose}>
              完成
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                稍后
              </Button>
              <Button
                variant="primary"
                onClick={() => void confirm()}
                disabled={blocked}
                pending={busy}
                title={
                  dirty > 0
                    ? "先处理未提交的改动"
                    : behind === 0
                      ? "已是最新"
                      : undefined
                }
              >
                <ArrowDownToLine size={14} />
                {diverged ? "合并远端并更新" : "快进更新"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPanel>
    </Dialog>
  );
}
