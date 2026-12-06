import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Check, Copy } from "@/shared/ui/icons";
import { GitCommitHorizontal } from "lucide-react";
import type {
  GitCommitDetail,
  GitCommitSummary,
} from "../../adapters/transport/project";
import { useMediaQuery } from "../../shared/hooks/useMediaQuery";
import { listen } from "../../shared/core/dom";
import { Drawer, DialogPanel, DialogTitle } from "../../shared/ui/ui/Dialog";
import { Button } from "../../shared/ui/ui/Button";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { buildCommitFileDiffs, summarizeCommitDiff } from "./commitDiff";
import { GitCommitDiffViewer } from "./GitCommitDiffViewer";


const SUBJECT_PREFIX = /^([a-z]{2,12})(?:\(([^)\n]{1,40})\))?(!)?:\s+([\s\S]+)$/;

interface SubjectParts {
  type: string;
  scope?: string;
  bang: string;
  rest: string;
}

function splitSubject(subject: string): SubjectParts | null {
  const match = subject.match(SUBJECT_PREFIX);
  if (!match) return null;
  return {
    type: match[1],
    scope: match[2],
    bang: match[3] ?? "",
    rest: match[4],
  };
}


function commitBody(message: string, subject: string): string {
  const trimmed = message.trim();
  if (!trimmed || trimmed === subject.trim()) return "";
  const [first, ...rest] = trimmed.split("\n");
  return first.trim() === subject.trim() ? rest.join("\n").trim() : trimmed;
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

export function GitCommitInspector({
  commit,
  detail,
  error,
  loading,
  refs,
  onClose,
  onRetry,
  onOpenCommit,
}: {
  commit: GitCommitSummary;
  detail: GitCommitDetail | null;
  error: string;
  loading: boolean;
  refs: ReactNode;
  onClose: () => void;
  onRetry: () => void;
  onOpenCommit?: (id: string) => void;
}) {
  const mobile = useMediaQuery("(max-width: 1023px)");
  const [copyResult, setCopyResult] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const copyStatus = copyResult?.id === commit.id ? copyResult.message : "";
  const subject = splitSubject(commit.subject);
  const body = detail ? commitBody(detail.message, commit.subject) : "";
  const fileDiffs = useMemo(
    () => (detail ? buildCommitFileDiffs(detail.files, detail.diff) : []),
    [detail],
  );
  const summary = useMemo(() => summarizeCommitDiff(fileDiffs), [fileDiffs]);

  




  const escape = useCallback(
    (event: KeyboardEvent) => {
      if (
        !mobile &&
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector(
          '[role="dialog"], [role="menu"], [data-slot="popover"]',
        )
      ) {
        event.preventDefault();
        onClose();
      }
    },
    [mobile, onClose],
  );
  const attachEscape = useCallback(
    (node: HTMLElement | null) => {
      if (!node || mobile) return undefined;
      return listen(document, "keydown", escape);
    },
    [mobile, escape],
  );

  async function copy() {
    const id = commit.id;
    try {
      await navigator.clipboard.writeText(id);
      setCopyResult({ id, message: "已复制 Commit ID" });
    } catch {
      setCopyResult({ id, message: "复制失败，请重试" });
    }
  }

  const title = (
    <span className="flex items-center gap-2 text-[13px] font-medium">
      <GitCommitHorizontal size={17} aria-hidden="true" />
      提交详情
    </span>
  );

  const subjectNode = subject ? (
    <>
      <span className="git-commit-kind">{subject.type}</span>
      {subject.scope ? (
        <span className="git-commit-scope">
          ({subject.scope}
          {subject.bang})
        </span>
      ) : subject.bang ? (
        <span className="git-commit-scope">{subject.bang}</span>
      ) : null}
      <span className="git-commit-colon">: </span>
      <span>{subject.rest}</span>
    </>
  ) : (
    commit.subject || "无提交说明"
  );

  const content = (
    <>
      <header className="git-commit-stage-head">
        {mobile ? (
          <DialogTitle className="sr-only">{title}</DialogTitle>
        ) : (
          <h2 id="git-inspector-title" className="sr-only">
            提交补丁
          </h2>
        )}
        <h3 className="git-commit-subject">{subjectNode}</h3>
        {refs ? <div className="git-commit-refs">{refs}</div> : null}
        <div className="git-commit-details">
          <p className="git-commit-details__who">
            <span className="git-commit-author">{detail?.author ?? commit.author}</span>
            {detail?.authorEmail ? (
              <span className="git-commit-email">{detail.authorEmail}</span>
            ) : null}
          </p>
          <p className="git-commit-details__meta">
            <time dateTime={commit.authoredAt} title={commit.authoredAt}>
              {formatDate(commit.authoredAt)}
            </time>
            <button
              type="button"
              className="git-commit-sha git-control"
              onClick={() => void copy()}
              aria-label="复制 Commit ID"
              title={commit.id}
            >
              <code aria-label={`Commit ID ${commit.id}`}>{commit.id.slice(0, 8)}</code>
              {copyStatus.startsWith("已复制") ? (
                <Check size={12} aria-hidden="true" />
              ) : (
                <Copy size={12} aria-hidden="true" />
              )}
            </button>
            <span
              role="status"
              className={copyStatus ? "git-commit-copy-status" : "sr-only"}
            >
              {copyStatus || "复制 Commit ID"}
            </span>
            {commit.parents.length ? (
              <span className="git-commit-parents">
                父提交
                {commit.parents.map((parent) => (
                  <button
                    key={parent}
                    type="button"
                    className="git-commit-parent git-control"
                    title={parent}
                    disabled={!onOpenCommit}
                    onClick={() => onOpenCommit?.(parent)}
                  >
                    {parent.slice(0, 8)}
                  </button>
                ))}
              </span>
            ) : (
              <span>初始提交</span>
            )}
            {detail ? (
              <span className="git-commit-stats" aria-label="改动统计">
                <span className="git-commit-stat-files">
                  <b>{summary.files}</b> 个文件
                </span>
                {summary.additions > 0 ? (
                  <span data-kind="add">+{summary.additions}</span>
                ) : null}
                {summary.deletions > 0 ? (
                  <span data-kind="del">−{summary.deletions}</span>
                ) : null}
                {summary.binary > 0 ? (
                  <span data-kind="binary">{summary.binary} 个二进制</span>
                ) : null}
              </span>
            ) : null}
          </p>
          {body ? <pre className="git-commit-message">{body}</pre> : null}
        </div>
      </header>
      {loading ? (
        <div
          role="status"
          className="git-commit-status"
        >
          <LoadingIcon size={15} />
          正在加载提交详情…
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="git-commit-error">
          <p>{error}</p>
          <Button className="git-control" size="sm" onClick={onRetry}>
            重试详情
          </Button>
        </div>
      ) : null}
      {detail ? (
        <GitCommitDiffViewer embedded files={fileDiffs} />
      ) : fileDiffs.length === 0 && detail ? (
        <p className="git-commit-empty">没有文件改动</p>
      ) : null}
    </>
  );

  if (mobile)
    return (
      <Drawer
        open
        onClose={onClose}
        backdropClassName="backdrop-blur-[5px]"
        className="git-inspector-drawer"
      >
        <DialogPanel className="git-inspector-panel git-commit-stage !w-[min(100%,720px)] !gap-0 !p-0">
          {content}
        </DialogPanel>
      </Drawer>
    );
  return (
    <section
      ref={attachEscape}
      className="git-commit-inspector git-commit-stage flex min-h-0 flex-col overflow-hidden"
      aria-labelledby="git-inspector-title"
    >
      {content}
    </section>
  );
}
