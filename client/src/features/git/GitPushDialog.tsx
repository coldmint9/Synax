import { useCallback, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, CloudUpload, RefreshCw } from "@/shared/ui/icons";
import { GitBranch } from "lucide-react";
import {
  Dialog,
  DialogBody,
  DialogCloseButton,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogIcon,
  DialogTitle,
} from "../../shared/ui/ui/Dialog";
import { Button } from "../../shared/ui/ui/Button";
import {
  projectApi,
  type GitPushReview,
} from "../../adapters/transport/project";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";





export function GitPushDialog({
  projectId,
  rootId,
  onClose,
  onPushed,
}: {
  projectId: string;
  rootId?: string;
  onClose: () => void;
  onPushed: () => void;
}) {
  const [review, setReview] = useState<GitPushReview | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [pushed, setPushed] = useState(0);
  const generation = useRef(0);
  const dates = new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  const loadReview = useCallback(() => {
    const version = ++generation.current;
    setLoading(true);
    setError("");
    void projectApi
      .gitPushReview(projectId, rootId)
      .then((value) => {
        if (version === generation.current) setReview(value);
      })
      .catch((cause) => {
        if (version === generation.current) setError(errorText(cause));
      })
      .finally(() => {
        if (version === generation.current) setLoading(false);
      });
  }, [projectId, rootId]);

  
  
  const attachReview = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return undefined;
      loadReview();
      return () => {
        generation.current += 1;
      };
    },
    [loadReview],
  );

  const push = async () => {
    if (!review || submitting || !review.commits.length) return;
    const version = generation.current;
    setSubmitting(true);
    setError("");
    try {
      const result = await projectApi.gitPushWorktree(projectId, {
        rootId,
        expectedHead: review.head,
        expectedBranch: review.branch,
        expectedUpstream: review.upstream,
      });
      if (version !== generation.current) return;
      setPushed(result.pushed);
      setSubmitting(false);
      onPushed();
    } catch (cause) {
      if (version !== generation.current) return;
      setError(errorText(cause));
      setReview(null);
      setSubmitting(false);
      loadReview();
    }
  };

  return (
    <Dialog open onClose={() => !submitting && onClose()} dismissible={!submitting}>
      <DialogContent size="md" ref={attachReview}>
          <DialogCloseButton disabled={submitting} />
          <DialogHeader>
            <DialogIcon className="bg-primary/10 text-primary">
              <CloudUpload size={18} />
            </DialogIcon>
            <div className="min-w-0">
              <DialogTitle>审阅待推送提交</DialogTitle>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                确认以下本地提交后，将它们推送到远程分支。
              </p>
            </div>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border/50 bg-secondary/35 px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <GitBranch size={13} className="shrink-0 text-primary" aria-hidden="true" />
                <span className="truncate font-mono">{review?.branch ?? "—"}</span>
              </div>
              {review && (
                <span className="shrink-0 text-xs text-muted-foreground">
                  {review.commits.length} 个待推送提交
                </span>
              )}
            </div>
            {review && (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                目标：<span className="font-mono">{review.upstream}</span>
              </p>
            )}
            {loading ? (
              <div
                role="status"
                className="flex items-center justify-center gap-2 rounded-lg border border-border/50 px-3 py-8 text-xs text-muted-foreground"
              >
                <LoadingIcon size={14} aria-hidden="true" />
                正在读取待推送提交…
              </div>
            ) : review?.commits.length ? (
              <ul
                aria-label="待推送提交"
                className="max-h-72 overflow-y-auto rounded-lg border border-border/50"
              >
                {review.commits.map((commit) => (
                  <li
                    key={commit.id}
                    className="space-y-1.5 border-b border-border/50 px-3 py-3 last:border-b-0"
                  >
                    <p className="text-sm font-medium leading-relaxed [overflow-wrap:anywhere]">
                      {commit.subject || "无提交说明"}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <code title={commit.id}>{commit.id.slice(0, 8)}</code>
                      <span className="[overflow-wrap:anywhere]">{commit.author}</span>
                      {Number.isFinite(Date.parse(commit.authoredAt)) && (
                        <time dateTime={commit.authoredAt}>
                          {dates.format(new Date(commit.authoredAt))}
                        </time>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              review && (
                <p className="rounded-lg border border-border/50 px-3 py-4 text-xs text-muted-foreground">
                  当前分支没有待推送的提交。
                </p>
              )
            )}
            {error && (
              <p
                role="alert"
                data-error-toast="off"
                className="flex items-start gap-2 rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs leading-relaxed text-destructive"
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{error}</span>
              </p>
            )}
            {pushed > 0 && (
              <p
                role="status"
                className="flex items-start gap-2 rounded-md border border-success/30 bg-success/[0.06] px-3 py-2 text-xs leading-relaxed text-success"
              >
                <CheckCircle2 size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{pushed} 个提交已推送到远程分支。</span>
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            {pushed > 0 ? (
              <Button variant="primary" size="sm" onClick={onClose}>
                完成
              </Button>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="mr-auto"
                  disabled={loading || submitting}
                  onClick={loadReview}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  刷新
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onClose}
                  disabled={submitting}
                >
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  pending={submitting}
                  disabled={loading || !review?.commits.length}
                  onClick={() => void push()}
                >
                  <CloudUpload size={14} aria-hidden="true" />
                  推送
                </Button>
              </>
            )}
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
