import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ChevronDown } from "@/shared/ui/icons";
import { GitBranch } from "lucide-react";
import type { GitWorkspaceSummary, ProjectWorkspaceRoot } from "../../adapters/transport/project";
import { listen } from "../../shared/core/dom";


export function shortenWorkspacePath(path: string, limit = 48): string {
  if (!path) return path;
  const home = path.match(/^\/Users\/[^/]+(\/.*)$/);
  const display = home ? `~${home[1]}` : path;
  if (display.length <= limit) return display;
  const parts = display.split("/");
  if (parts.length <= 3) {
    const keep = Math.max(10, Math.floor((limit - 1) / 2));
    return `${display.slice(0, keep)}…${display.slice(-keep)}`;
  }
  return `${parts.slice(0, 2).join("/")}/…/${parts.slice(-2).join("/")}`;
}

export function GitProjectSwitcher({
  roots,
  rootId,
  workspace,
  disabled,
  onSelect,
  onPull,
}: {
  roots: ProjectWorkspaceRoot[];
  rootId: string | null;
  workspace: GitWorkspaceSummary | null;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onPull?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const current = roots.find((root) => root.id === rootId) ?? roots[0] ?? null;
  const behind = workspace?.checkout?.behind ?? 0;

  
  const placePanel = useCallback(() => {
    const trigger = rootRef.current?.querySelector("button");
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const box = trigger.getBoundingClientRect();
    const width = panel.offsetWidth;
    const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
    panel.style.top = `${Math.round(box.bottom + 8)}px`;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.visibility = "visible";
  }, []);

  
  
  const attachPanel = useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      if (!node) return undefined;
      
      
      node.style.visibility = "hidden";
      placePanel();
      const frame = window.requestAnimationFrame(placePanel);
      const offResize = listen(window, "resize", placePanel);
      const offPointer = listen(document, "mousedown", (event) => {
        const target = event.target as Node;
        if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
        setOpen(false);
      });
      const offKey = listen(document, "keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        setOpen(false);
      });
      return () => {
        window.cancelAnimationFrame(frame);
        offResize?.();
        offPointer?.();
        offKey?.();
        if (panelRef.current === node) panelRef.current = null;
      };
    },
    
    [placePanel, roots.length],
  );

  if (!roots.length && !current) return null;

  return (
    <div className="git-project-switcher-wrap" ref={rootRef}>
      <button
        type="button"
        className="git-project-switcher git-control"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="切换项目"
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="git-project-switcher__kicker">项目</span>
        <span className="git-project-switcher__name" title={current?.path ?? current?.name}>
          {current?.name ?? "项目"}
        </span>
        <ChevronDown
          className="git-project-switcher__chev"
          size={12}
          aria-hidden="true"
        />
      </button>
      {open
        ? createPortal(
        <div
          ref={attachPanel}
          className="git-project-popover"
          role="dialog"
          aria-label="切换项目"
          data-slot="popover"
        >
          <div className="git-project-popover__head">项目</div>
          {roots.length === 0 ? (
            <p className="git-project-empty">项目默认仓库</p>
          ) : (
            roots.map((root) => {
              const active = root.id === rootId;
              return (
                <button
                  key={root.id}
                  type="button"
                  className="git-project git-control"
                  data-active={active}
                  disabled={disabled || root.status !== "available"}
                  title={root.path}
                  onClick={() => {
                    onSelect(root.id);
                    setOpen(false);
                  }}
                >
                  <span className="git-project__name">{root.name}</span>
                  <span className="git-project__path">
                    {shortenWorkspacePath(root.path)}
                  </span>
                  {active && workspace?.checkout ? (
                    <span className="git-project__branch">
                      <GitBranch size={11} aria-hidden="true" />
                      <span className="git-project__branch-name">
                        {workspace.checkout.branch ?? "HEAD"}
                      </span>
                      {behind > 0 ? (
                        <span className="git-project__behind">↓{behind}</span>
                      ) : null}
                      {workspace.checkout.ahead > 0 ? (
                        <span className="git-project__ahead">
                          ↑{workspace.checkout.ahead}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </button>
              );
            })
          )}
          {onPull && rootId && behind > 0 ? (
            <button
              type="button"
              className="git-project-pull git-control"
              onClick={() => {
                onPull();
                setOpen(false);
              }}
            >
              <ArrowDown size={13} aria-hidden="true" />
              拉取 {behind} 个提交
            </button>
          ) : null}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
