import { useCallback, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "@/shared/ui/icons";
import { FileDiff } from "lucide-react";
import type { CommitDiffLine, CommitFileDiff } from "./commitDiff";
import { buildDiffVirtualModel, type DiffVirtualRow } from "./diffVirtualModel";
import { useDiffVirtualWindow } from "./useDiffVirtualWindow";
import { listen } from "../../shared/core/dom";
import { Dialog, DialogPanel, DialogTitle } from "../../shared/ui/ui/Dialog";
import { Button } from "../../shared/ui/ui/Button";

function lineSign(line: CommitDiffLine): string {
  if (line.kind === "add") return "+";
  if (line.kind === "del") return "-";
  if (line.kind === "context") return " ";
  return "";
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span className="git-file-status" data-status={status.slice(0, 1)}>
      {status.slice(0, 1)}
    </span>
  );
}

function FileStats({ file }: { file: CommitFileDiff }) {
  return (
    <span className="git-diff-stats">
      {file.additions > 0 ? <span data-kind="add">+{file.additions}</span> : null}
      {file.deletions > 0 ? <span data-kind="del">−{file.deletions}</span> : null}
      {file.binary ? <span data-kind="binary">二进制</span> : null}
    </span>
  );
}

function FileHead({
  file,
  open,
  embedded,
  onToggle,
}: {
  file: CommitFileDiff;
  open: boolean;
  embedded: boolean;
  onToggle: () => void;
}) {
  return (
    <header className="git-diff-file-head">
      <button
        type="button"
        className="git-diff-file-open"
        onClick={onToggle}
        aria-expanded={embedded ? open : undefined}
        aria-label={
          embedded
            ? open
              ? `折叠 ${file.path}`
              : `展开 ${file.path}`
            : `只看 ${file.path} 的差异`
        }
      >
        <StatusBadge status={file.status} />
        <span className="git-diff-file-path" title={file.path}>
          {file.path}
        </span>
        <FileStats file={file} />
        <ChevronRight
          className={`git-diff-file-chevron${open ? " is-open" : ""}`}
          size={13}
          aria-hidden="true"
        />
      </button>
    </header>
  );
}

function DiffLineRow({ line }: { line: CommitDiffLine }) {
  return (
    <div className="git-diff-line" data-kind={line.kind}>
      <span className="git-diff-ln">{line.oldLine ?? ""}</span>
      <span className="git-diff-ln">{line.newLine ?? ""}</span>
      <span className="git-diff-sign" aria-hidden="true">
        {lineSign(line)}
      </span>
      <span className="git-diff-code">{line.text || " "}</span>
    </div>
  );
}

function VirtualDiffRow({
  row,
  index,
  height,
  collapsed,
  focusedPath,
  embedded,
  onToggle,
}: {
  row: DiffVirtualRow;
  index: number;
  height: number;
  collapsed: ReadonlySet<string>;
  focusedPath: string | null;
  embedded: boolean;
  onToggle: (path: string) => void;
}) {
  if (row.kind === "file") {
    const open = !collapsed.has(row.path);
    return (
      <section
        data-virtual-index={index}
        aria-label={row.path}
        data-path={row.path}
        data-collapsed={open ? undefined : "true"}
        data-focused={focusedPath === row.path ? "true" : undefined}
        style={{ height }}
      >
        <FileHead
          file={row.file}
          open={open}
          embedded={embedded}
          onToggle={() => onToggle(row.path)}
        />
      </section>
    );
  }
  if (row.kind === "empty") {
    return (
      <p className="git-diff-empty" data-virtual-index={index} data-path={row.path} style={{ height }}>
        {row.message}
      </p>
    );
  }
  return (
    <div data-virtual-index={index} style={{ height }}>
      <DiffLineRow line={row.line} />
    </div>
  );
}








export function GitCommitDiffViewer({
  files,
  activePath = null,
  onSelect,
  onClose,
  embedded = false,
}: {
  files: CommitFileDiff[];
  
  activePath?: string | null;
  onSelect?: (path: string | null) => void;
  onClose?: () => void;
  
  embedded?: boolean;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const fileKey = files.map((file) => file.path).join("\0");
  const pendingReveal = useRef<string | null>(null);
  
  
  
  const lastFileKey = useRef(fileKey);
  if (lastFileKey.current !== fileKey) {
    lastFileKey.current = fileKey;
    pendingReveal.current = null;
    if (collapsed.size > 0) setCollapsed(new Set());
    if (focusedPath !== null) setFocusedPath(null);
  }
  const activeIndex = activePath
    ? files.findIndex((file) => file.path === activePath)
    : -1;
  const active = activeIndex >= 0 ? files[activeIndex] : null;
  const showAll = embedded || !active;
  const model = useMemo(
    () => buildDiffVirtualModel(showAll ? files : active ? [active] : [], collapsed, { headers: showAll }),
    [files, active, collapsed, showAll],
  );
  const { attachViewport, range, stickyPath, scrollToIndex } =
    useDiffVirtualWindow(model);

  
  
  const scrollKey = `${activePath ?? ""}\u0000${embedded ? "embedded" : "dialog"}`;
  const lastScrollKey = useRef(scrollKey);

  const revealFile = (path: string) => {
    setFocusedPath(path);
    if (!collapsed.has(path)) {
      const index = model.rowStartOfPath(path);
      if (index >= 0) scrollToIndex(index);
      return;
    }
    setCollapsed((current) => {
      if (!current.has(path)) return current;
      const next = new Set(current);
      next.delete(path);
      return next;
    });
    
    
    pendingReveal.current = path;
  };

  
  
  
  const moveFile = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key !== "n" && event.key !== "p") return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.closest(
        "input, textarea, select, [contenteditable]:not([contenteditable=false])",
      )
    )
      return;
    if (
      document.querySelector(
        '[role="dialog"], [role="menu"], [data-slot="popover"]',
      )
    )
      return;
    if (!files.length) return;
    event.preventDefault();
    const current = focusedPath
      ? files.findIndex((file) => file.path === focusedPath)
      : -1;
    const nextIndex =
      event.key === "n"
        ? Math.min(files.length - 1, current + 1)
        : current <= 0
          ? 0
          : current - 1;
    const next = files[nextIndex];
    if (next) revealFile(next.path);
  };
  const moveFileRef = useRef(moveFile);
  moveFileRef.current = moveFile;

  const attachBody = useCallback(
    (node: HTMLDivElement | null) => {
      if (node && lastScrollKey.current !== scrollKey) {
        lastScrollKey.current = scrollKey;
        if (!embedded) node.scrollTop = 0;
      }
      const detachViewport = attachViewport(node);
      if (!node) return detachViewport;
      const revealPath = pendingReveal.current;
      if (revealPath) {
        pendingReveal.current = null;
        const index = model.rowStartOfPath(revealPath);
        if (index >= 0) scrollToIndex(index);
      }
      const offKeyDown = embedded
        ? listen(document, "keydown", (event) => moveFileRef.current(event))
        : undefined;
      return () => {
        detachViewport?.();
        offKeyDown?.();
      };
    },
    [attachViewport, embedded, model, scrollKey, scrollToIndex],
  );

  const toggleFile = (path: string) => {
    if (!embedded) {
      onSelect?.(path);
      return;
    }
    setFocusedPath(path);
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  const visibleAdditions = showAll ? additions : (active?.additions ?? 0);
  const visibleDeletions = showAll ? deletions : (active?.deletions ?? 0);
  const summary = [
    showAll ? `${files.length} 个文件` : `${activeIndex + 1} / ${files.length} 个文件`,
    visibleAdditions > 0 ? `+${visibleAdditions}` : "",
    visibleDeletions > 0 ? `−${visibleDeletions}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const stickyFile = stickyPath
    ? files.find((file) => file.path === stickyPath)
    : undefined;

  const body = (
    <div
      className="git-diff-viewer-body"
      ref={attachBody}
      tabIndex={0}
      role="region"
      aria-label={showAll ? "全部文件差异" : `${active?.path} 的差异`}
    >
      {files.length === 0 ? (
        <p className="git-diff-empty">这个提交没有文件改动</p>
      ) : (
        <>
          {stickyFile ? (
            <div className="git-diff-sticky-host">
              <section
                data-path={stickyFile.path}
                data-focused={focusedPath === stickyFile.path ? "true" : undefined}
              >
                <FileHead
                  file={stickyFile}
                  open={!collapsed.has(stickyFile.path)}
                  embedded={embedded}
                  onToggle={() => toggleFile(stickyFile.path)}
                />
              </section>
            </div>
          ) : null}
          <div
            className="git-diff-virtual-space"
            style={{ height: range.totalHeight, minWidth: model.minWidth }}
          >
            <div
              className="git-diff-virtual-rows"
              style={{ transform: `translateY(${range.offset}px)` }}
            >
              {Array.from({ length: Math.max(0, range.end - range.start) }, (_, offset) => {
                const index = range.start + offset;
                const row = model.rowAt(index);
                return (
                  <VirtualDiffRow
                    key={row.key}
                    row={row}
                    index={index}
                    height={model.heightOf(index)}
                    collapsed={collapsed}
                    focusedPath={focusedPath}
                    embedded={embedded}
                    onToggle={toggleFile}
                  />
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );

  if (embedded) {
    return (
      <div className="git-diff-viewer git-diff-viewer--embedded">
        {body}
      </div>
    );
  }

  return (
    <Dialog open onClose={onClose ?? (() => {})} backdropClassName="bg-black/55">
      <DialogPanel className="git-diff-viewer">
        <header className="git-diff-viewer-head">
          <span className="git-diff-viewer-icon" aria-hidden="true">
            <FileDiff size={16} />
          </span>
          {active ? <StatusBadge status={active.status} /> : null}
          <div className="git-diff-viewer-identity">
            <DialogTitle
              className="git-diff-viewer-title"
              title={active?.path}
            >
              {active ? active.path : "全部改动"}
            </DialogTitle>
            <span className="git-diff-viewer-sub">
              {summary}
              {active?.binary ? " · 二进制" : ""}
            </span>
          </div>
          <div className="git-diff-viewer-actions">
            {!showAll && files.length > 1 ? (
              <>
                <Button
                  className="git-control"
                  iconOnly
                  variant="ghost"
                  size="sm"
                  disabled={activeIndex <= 0}
                  aria-label="上一个文件"
                  onClick={() => onSelect?.(files[activeIndex - 1]?.path ?? null)}
                >
                  <ChevronLeft size={15} aria-hidden="true" />
                </Button>
                <Button
                  className="git-control"
                  iconOnly
                  variant="ghost"
                  size="sm"
                  disabled={activeIndex >= files.length - 1}
                  aria-label="下一个文件"
                  onClick={() =>
                    onSelect?.(files[activeIndex + 1]?.path ?? active?.path ?? null)
                  }
                >
                  <ChevronRight size={15} aria-hidden="true" />
                </Button>
                <span className="git-diff-viewer-divider" aria-hidden="true" />
              </>
            ) : null}
            <Button
              className="git-control"
              iconOnly
              variant="ghost"
              size="sm"
              aria-label="关闭文件差异"
              onClick={onClose}
            >
              <X size={16} aria-hidden="true" />
            </Button>
          </div>
        </header>
        {body}
      </DialogPanel>
    </Dialog>
  );
}
