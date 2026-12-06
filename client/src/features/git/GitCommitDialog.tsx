import { useCallback, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, RefreshCw } from "@/shared/ui/icons";
import { GitBranch, GitCommit } from "lucide-react";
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
import { Checkbox } from "../../shared/ui/ui/Toggle";
import { Label, TextArea } from "../../shared/ui/ui/Field";
import {
  projectApi,
  type GitCommitPreview,
  type GitCommitResult,
} from "../../adapters/transport/project";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";





export function GitCommitDialog({
  projectId,
  rootId,
  onClose,
  onCommitted,
}: {
  projectId: string;
  rootId?: string;
  onClose: () => void;
  onCommitted: (result: GitCommitResult) => void;
}) {
  const [preview, setPreview] = useState<GitCommitPreview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState<"commit" | "push" | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<GitCommitResult | null>(null);
  const generation = useRef(0);

  const loadPreview = useCallback(() => {
    const version = ++generation.current;
    setLoading(true);
    setError("");
    void projectApi
      .gitCommitPreview(projectId, rootId)
      .then((value) => {
        if (version !== generation.current) return;
        setPreview(value);
        setSelected(value.files.map((file) => file.path));
      })
      .catch((cause) => {
        if (version === generation.current) setError(errorText(cause));
      })
      .finally(() => {
        if (version === generation.current) setLoading(false);
      });
  }, [projectId, rootId]);

  
  
  const attachPreview = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return undefined;
      loadPreview();
      return () => {
        generation.current += 1;
      };
    },
    [loadPreview],
  );

  const files = preview?.files ?? [];
  const submit = async (push: boolean) => {
    if (!preview || submitting) return;
    if (!message.trim()) {
      setError("请先填写提交说明。");
      return;
    }
    if (!selected.length) {
      setError("选择要提交的文件。");
      return;
    }
    const version = generation.current;
    setSubmitting(push ? "push" : "commit");
    setError("");
    try {
      const committed = await projectApi.gitCommitWorktree(projectId, {
        rootId,
        message: message.trim(),
        
        paths: selected.length === files.length ? undefined : selected,
        push,
        expectedHead: preview.head,
      });
      if (version !== generation.current) return;
      setResult(committed);
      onCommitted(committed);
    } catch (cause) {
      if (version === generation.current) setError(errorText(cause));
    } finally {
      if (version === generation.current) setSubmitting(null);
    }
  };

  const busy = submitting !== null;
  const toggle = (path: string) =>
    setSelected((current) =>
      current.includes(path)
        ? current.filter((item) => item !== path)
        : [...current, path],
    );

  return (
    <Dialog open onClose={() => !busy && onClose()} dismissible={!busy}>
      <DialogContent size="sm" ref={attachPreview} className="sm:max-w-lg">
          <DialogCloseButton disabled={busy} />
          <DialogHeader>
            <DialogIcon className="bg-primary/10 text-primary">
              <GitCommit size={18} />
            </DialogIcon>
            <DialogTitle>提交当前分支</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4">
            {result ? (
              <div
                role="status"
                className="flex items-start gap-3 rounded-lg border border-success/30 bg-success/[0.06] px-3 py-3"
              >
                <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-success" />
                <div className="min-w-0 space-y-1">
                  <p className="text-xs leading-relaxed text-foreground/90">
                    {result.pushed
                      ? `已提交并推送 ${result.head.slice(0, 8)}`
                      : `已在本地提交 ${result.head.slice(0, 8)}`}
                  </p>
                  <p className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
                    <GitBranch size={10} className="shrink-0" />
                    <span className="truncate font-mono">
                      {result.upstream ?? result.branch}
                    </span>
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/40 bg-secondary/40 px-3 py-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-[11px]">
                    <GitBranch size={11} className="shrink-0 text-primary" />
                    <span className="truncate font-mono text-foreground/85">
                      {preview?.branch ?? "未命名分支"}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {loading
                      ? "正在读取改动…"
                      : files.length
                        ? `${selected.length} / ${files.length} 个文件`
                        : "没有未提交的改动"}
                  </span>
                </div>
                {loading ? (
                  <div
                    role="status"
                    className="flex items-center justify-center gap-2 rounded-lg border border-border/50 px-3 py-8 text-xs text-muted-foreground"
                  >
                    <LoadingIcon size={14} aria-hidden="true" />
                    正在读取改动…
                  </div>
                ) : files.length ? (
                  <ul
                    aria-label="待提交文件"
                    className="max-h-56 overflow-y-auto rounded-lg border border-border/50"
                  >
                    {files.map((file) => (
                      <li
                        key={file.path}
                        className="flex items-center gap-2.5 border-b border-border/50 px-3 py-2 text-xs last:border-b-0"
                      >
                        <Checkbox
                          checked={selected.includes(file.path)}
                          onChange={() => toggle(file.path)}
                          aria-label={file.path}
                          disabled={busy}
                        />
                        <span
                          className="min-w-0 flex-1 truncate font-mono text-[11px] [overflow-wrap:anywhere]"
                          title={file.path}
                        >
                          {file.path}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {file.code}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="rounded-lg border border-border/50 px-3 py-4 text-xs text-muted-foreground">
                    当前分支没有未提交的改动。
                  </p>
                )}
                {preview?.truncated && (
                  <p className="text-[11px] text-muted-foreground">
                    仅列出前 {files.length} 个改动文件。
                  </p>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="git-commit-message">提交说明</Label>
                  <TextArea
                    id="git-commit-message"
                    rows={4}
                    value={message}
                    disabled={busy}
                    placeholder="说明这次改动做了什么"
                    onChange={(event) => setMessage(event.target.value)}
                  />
                </div>
              </>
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
          </DialogBody>
          <DialogFooter>
            {result ? (
              <Button variant="primary" size="sm" onClick={onClose}>
                完成
              </Button>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="mr-auto"
                  disabled={busy}
                  onClick={loadPreview}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  刷新
                </Button>
                <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
                  取消
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  pending={submitting === "commit"}
                  disabled={busy || loading || !files.length}
                  onClick={() => void submit(false)}
                >
                  仅提交
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  pending={submitting === "push"}
                  disabled={busy || loading || !files.length || !preview?.upstream}
                  title={
                    preview?.upstream
                      ? `提交并推送到 ${preview.upstream}`
                      : "当前分支没有上游分支"
                  }
                  onClick={() => void submit(true)}
                >
                  提交并推送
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
