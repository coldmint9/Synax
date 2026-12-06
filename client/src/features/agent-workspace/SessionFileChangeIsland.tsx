import { memo, useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileDiff } from "lucide-react";
import {
  type SessionEnvironmentFile,
} from "../../adapters/transport/agentRuntime";
import {
  createFrameCoalescer,
  listen,
  observeResize,
  type FrameCoalescer,
} from "../../shared/core/dom";
import { useSessionWorkspaceEnvironment } from "./SessionEnvironmentContext";
import { FileTypeIcon } from "./FileTypeIcon";
import { openWorkspaceDiff } from "./state/sessionWorkspaceStore";

const EMPTY_FILES: SessionEnvironmentFile[] = [];


function positionFileIslandMenu(pill: HTMLElement, menu: HTMLElement) {
  const pillRect = pill.getBoundingClientRect();
  const gap = 6;
  const edge = 12;
  const above = Math.max(0, pillRect.top - gap - edge);
  const below = Math.max(0, window.innerHeight - pillRect.bottom - gap - edge);
  const placeAbove =
    above >= Math.min(menu.scrollHeight, 256) || above >= below;
  const available = placeAbove ? above : below;
  const height = Math.min(menu.scrollHeight, 256, available);
  const width = menu.getBoundingClientRect().width;
  menu.style.maxHeight = `${Math.min(256, available)}px`;
  menu.style.top = `${placeAbove ? pillRect.top - gap - height : pillRect.bottom + gap}px`;
  menu.style.left = `${Math.max(edge, Math.min(pillRect.left + pillRect.width / 2 - width / 2, window.innerWidth - edge - width))}px`;
}

function statusLabel(status: SessionEnvironmentFile["status"]): string {
  switch (status) {
    case "added":
      return "新增";
    case "modified":
      return "修改";
    case "deleted":
      return "删除";
    case "renamed":
      return "重命名";
    case "untracked":
      return "新增";
    default:
      return "变更";
  }
}









export const SessionFileChangeIsland = memo(function SessionFileChangeIsland({
  sessionId,
  isRunning,
}: {
  sessionId: string;
  
  isRunning?: boolean;
}) {
  const { sessionId: environmentSessionId, environment } =
    useSessionWorkspaceEnvironment(sessionId);
  const files =
    environmentSessionId === sessionId
      ? (environment?.agentChangedFiles ?? EMPTY_FILES)
      : EMPTY_FILES;
  const [open, setOpen] = useState(false);
  
  
  const [openFor, setOpenFor] = useState(sessionId);
  if (openFor !== sessionId) {
    setOpenFor(sessionId);
    if (open) setOpen(false);
  }
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  
  
  const repositionRef = useRef<FrameCoalescer | null>(null);
  if (repositionRef.current === null) {
    repositionRef.current = createFrameCoalescer(() => {
      const pill = pillRef.current;
      const menu = menuRef.current;
      if (pill && menu) positionFileIslandMenu(pill, menu);
    });
  }

  const attachRoot = useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    if (!node || !open) return undefined;
    const offPointerDown = listen(document, "mousedown", (event) => {
      if (
        !rootRef.current?.contains(event.target as Node) &&
        !menuRef.current?.contains(event.target as Node)
      )
        setOpen(false);
    });
    const offKeyDown = listen(document, "keydown", (event) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      pillRef.current?.focus();
    });
    return () => {
      offPointerDown?.();
      offKeyDown?.();
    };
  }, [open]);

  const attachMenu = useCallback((node: HTMLDivElement | null) => {
    menuRef.current = node;
    if (!node) {
      repositionRef.current?.cancel();
      return undefined;
    }
    const pill = pillRef.current;
    if (pill) positionFileIslandMenu(pill, node);
    const schedule = () => repositionRef.current?.schedule();
    const cleanups = [
      pill ? observeResize(pill, schedule) : undefined,
      observeResize(node, schedule),
      listen(window, "resize", schedule),
      listen(window, "scroll", schedule, { capture: true }),
    ];
    return () => {
      for (const cleanup of cleanups) cleanup?.();
      repositionRef.current?.cancel();
      if (menuRef.current === node) menuRef.current = null;
    };
  }, []);

  if (files.length === 0) return null;

  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);

  return (
    <div ref={attachRoot} className="session-file-island">
      <button
        ref={pillRef}
        type="button"
        className="session-file-island-pill"
        data-running={isRunning ? "true" : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`${files.length} 个文件已更改`}
        title={files.map((file) => file.path).join("\n")}
        onClick={() => setOpen((value) => !value)}
      >
        <FileDiff size={12} className="session-file-island-icon" />
        <span className="session-file-island-label">
          {files.length} 个文件已更改
        </span>
        {additions > 0 ? (
          <span className="session-file-island-add">+{additions}</span>
        ) : null}
        {deletions > 0 ? (
          <span className="session-file-island-del">-{deletions}</span>
        ) : null}
      </button>

      {open
        ? createPortal(
            <div ref={attachMenu} className="session-file-island-menu" role="menu">
              {files.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  role="menuitem"
                  className="session-file-island-row"
                  title={file.path}
                  onClick={() => {
                    openWorkspaceDiff(sessionId, file.path);
                    setOpen(false);
                  }}
                >
                  <FileTypeIcon path={file.path} />
                  <span className="session-file-island-status">
                    {statusLabel(file.status)}
                  </span>
                  <span className="session-file-island-path">{file.path}</span>
                  <span className="session-file-island-stats">
                    {file.additions > 0 ? (
                      <span className="session-file-island-add">
                        +{file.additions}
                      </span>
                    ) : null}
                    {file.deletions > 0 ? (
                      <span className="session-file-island-del">
                        -{file.deletions}
                      </span>
                    ) : null}
                  </span>
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
});
