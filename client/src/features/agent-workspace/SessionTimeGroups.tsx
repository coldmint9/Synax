import { ChevronDown } from "@/shared/ui/icons";
import { useCallback, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useVirtualWindow } from "../../shared/lib/virtualWindow";
import { useShellStore } from "../../shared/state/shellStore";
import {
  SESSION_INITIAL_PAGE_SIZE,
  SESSION_PAGE_SIZE,
} from "../../shared/lib/sessionListPaging";
import "./sessionListReveal.css";
import { useLocale } from "../../shared/hooks/useLocale";
import { useMediaQuery } from "../../shared/hooks/useMediaQuery";
import { SynaxWordmark } from "./SynaxWordmark";
import { SessionTreeItem } from "./SessionTreeItem";
import type { SessionTreeNode, TimeGroup } from "./useSessionList";
import {
  orderedSessionStatusTones,
  type SessionStatusCounts,
  type SessionStatusTone,
} from "./sessionStatusDot";
import type { I18nKey } from "../../shared/lib/i18n";
import type { SessionAction, SessionActionTarget } from "./SessionActionsDialog";






export interface SessionListVirtualMetrics {
  
  rowHeight: number;
  
  previewRowHeight: number;
  
  headerHeight: number;
  
  headerSeparation: number;
  
  maxHeight: number;
}


type WindowRow =
  | {
      kind: "header";
      key: string;
      groupKey: string;
      label: string;
      count: number;
      statusCounts?: SessionStatusCounts;
      collapsible: boolean;
      collapsed: boolean;
      height: number;
    }
  | { kind: "session"; key: string; node: SessionTreeNode; height: number }
  
  | { kind: "reveal"; key: string; height: number };

const NO_WINDOW_ROWS: WindowRow[] = [];





const REVEAL_ROW_HEIGHT = 34;

interface Props {
  groups: TimeGroup[];
  selectedId: string | null;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  isLoadingMore: boolean;
  hasMore: boolean;
  hideGroupHeaders?: boolean;
  emptyLabel?: string;
  onSelect: (id: string) => void;
  onToggleGroup: (key: string) => void;
  onToggleExpand: (id: string) => void;
  onLoadMore: () => void | Promise<void>;
  onDelete: (id: string) => void;
  onTogglePin?: (id: string) => void | Promise<void>;
  onSessionAction?: (kind: SessionAction, session: SessionActionTarget) => void;
  
  onRenderedRows?: (nodes: SessionTreeNode[]) => void;
  




  virtualize?: SessionListVirtualMetrics;
  
  label?: string;
}


const STATUS_TONE_DOT: Record<SessionStatusTone, string> = {
  warning: "bg-warning",
  danger: "bg-destructive",
  running: "bg-run",
  success: "bg-success",
};

const STATUS_TONE_LABEL: Record<SessionStatusTone, I18nKey> = {
  warning: "sessionGroupStatusWaiting",
  danger: "activityStatusFailed",
  running: "activityStatusRunning",
  success: "activityStatusCompleted",
};


function GroupStatusDots({ counts }: { counts?: SessionStatusCounts }) {
  const { t } = useLocale();
  const tones = orderedSessionStatusTones(counts ?? {});
  if (tones.length === 0) return null;
  const summary = tones
    .map((tone) => `${t(STATUS_TONE_LABEL[tone])} ${counts?.[tone] ?? 0}`)
    .join(" · ");
  return (
    <span
      className="session-list-group-status"
      role="img"
      aria-label={summary}
      title={summary}
    >
      {tones.map((tone) => (
        <span
          key={tone}
          aria-hidden="true"
          className={`session-list-group-status-dot ${STATUS_TONE_DOT[tone]}`}
        />
      ))}
    </span>
  );
}


function SessionListReveal({ reveal, reduceMotion, children }: {
  reveal: boolean;
  
  reduceMotion: boolean;
  children: ReactNode;
}) {
  const [revealing, setRevealing] = useState(reveal);
  
  if (reduceMotion && revealing) setRevealing(false);
  return (
    <div
      className="session-list-reveal"
      data-revealing={revealing || undefined}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setRevealing(false);
      }}
    >
      <div className="session-list-reveal-content">{children}</div>
    </div>
  );
}


function WindowHeading({
  row,
  onToggleGroup,
}: {
  row: Extract<WindowRow, { kind: "header" }>;
  onToggleGroup: (key: string) => void;
}) {
  return row.collapsible ? (
    <button
      type="button"
      className="list-section-label session-list-section-toggle w-full cursor-pointer"
      onClick={() => onToggleGroup(row.groupKey)}
      aria-expanded={!row.collapsed}
    >
      <ChevronDown
        size={13}
        className="session-list-section-chevron"
        aria-hidden="true"
      />
      {row.label}
      <GroupStatusDots counts={row.statusCounts} />
      <span className="text-muted-foreground/60">· {row.count}</span>
    </button>
  ) : (
    <div className="list-section-label session-list-section-label w-full">
      {row.label}
      <GroupStatusDots counts={row.statusCounts} />
      <span className="text-muted-foreground/60">· {row.count}</span>
    </div>
  );
}

export function SessionTimeGroups({
  groups,
  selectedId,
  isLoadingMore,
  hasMore,
  isLoading = false,
  error,
  onRetry,
  hideGroupHeaders = false,
  emptyLabel,
  onSelect,
  onToggleGroup,
  onToggleExpand,
  onLoadMore,
  onDelete,
  onTogglePin,
  onSessionAction,
  onRenderedRows,
  virtualize,
  label,
}: Props) {
  const { locale } = useLocale();
  const displayMode = useShellStore(
    (state) => state.preferences.sessionListDisplayMode,
  );
  const groupId = useId();
  const listId = `${groupId}-list`;
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [visibleCount, setVisibleCount] = useState(SESSION_INITIAL_PAGE_SIZE);
  const [revealBaseline, setRevealBaseline] = useState<Set<string> | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [pageFailed, setPageFailed] = useState(false);
  const pageRequested = useRef(false);
  const pending = useRef(false);

  
  let remaining = visibleCount;
  const visibleGroups = groups
    .map((group) => {
      const limit = Math.max(remaining, 0);
      let cut = Math.min(limit, group.sessions.length);
      
      
      
      while (cut < group.sessions.length && group.sessions[cut].depth > 0) {
        cut += 1;
      }
      const rows = group.sessions.slice(0, cut);
      remaining -= rows.length;
      return {
        ...group,
        rows,
        
        count: rows.length,
        collapsed: group.collapsible === true && group.collapsed,
      };
    })
    .filter((group) => group.rows.length > 0);
  
  const renderedRows = visibleGroups
    .filter((group) => !group.collapsed)
    .flatMap((group) => group.rows);
  
  const renderedKey = renderedRows
    .map((node) => `${node.session.id}:${node.session.status}:${node.session.updatedAt}`)
    .join(",");
  
  
  const publishRenderedRows = useCallback((node: HTMLElement | null) => {
    if (node) onRenderedRows?.(renderedRows);
  }, [renderedKey, onRenderedRows]);
  
  
  
  
  const windowKey = visibleGroups
    .map(
      (group) =>
        `${group.key}|${group.collapsed ? 1 : 0}|${group.collapsible === true ? 1 : 0}|${group.label}|${JSON.stringify(group.statusCounts ?? {})}|${group.rows
          .map(
            (node) =>
              `${node.session.id}:${node.depth}:${node.session.status}:${node.session.updatedAt}:${node.expanded ? 1 : 0}:${node.descendantSelected ? 1 : 0}:${node.children.length}`,
          )
          .join(",")}`,
    )
    .join("//");
  
  
  const totalRows = groups.reduce((sum, group) => sum + group.sessions.length, 0);
  const anyExpanded = visibleGroups.some((group) => !group.collapsed);
  const busy = isLoadingMore || requesting;
  const canReveal = hasMore || visibleCount < totalRows;
  const showReveal = (anyExpanded || totalRows === 0) && (canReveal || busy);
  const revealLabel = busy
    ? locale === "zh" ? "正在加载…" : "Loading…"
    : locale === "zh" ? "展开更多" : "Show more";
  const windowRows = useMemo<WindowRow[]>(() => {
    if (!virtualize) return NO_WINDOW_ROWS;
    const rows: WindowRow[] = [];
    visibleGroups.forEach((group, index) => {
      if (!hideGroupHeaders && group.label) {
        const separated = index > 0 && Boolean(visibleGroups[index - 1]?.label);
        rows.push({
          kind: "header",
          key: `header:${group.key}`,
          groupKey: group.key,
          label: group.label,
          count: group.count,
          statusCounts: group.statusCounts,
          collapsible: group.collapsible === true,
          collapsed: group.collapsed,
          height:
            virtualize.headerHeight + (separated ? virtualize.headerSeparation : 0),
        });
      }
      if (group.collapsed) return;
      for (const node of group.rows) {
        rows.push({
          kind: "session",
          key: node.session.id,
          node,
          height:
            displayMode === "preview" &&
            node.depth === 0 &&
            node.children.length === 0
              ? virtualize.previewRowHeight
              : virtualize.rowHeight,
        });
      }
    });
    if (showReveal) {
      rows.push({ kind: "reveal", key: "reveal-more", height: REVEAL_ROW_HEIGHT });
    }
    return rows;
  }, [windowKey, virtualize, hideGroupHeaders, displayMode, showReveal]);
  const windowHeights = useMemo(
    () => windowRows.map((row) => row.height),
    [windowRows],
  );
  
  const windowed = useVirtualWindow(
    windowRows.length,
    virtualize?.rowHeight ?? 1,
    virtualize?.maxHeight ?? 1,
    windowRows.length > 0 ? windowHeights : undefined,
  );
  const revealMore = async () => {
    if (pending.current || busy || !canReveal) return;
    setPageFailed(false);
    setRevealBaseline(new Set(visibleGroups.flatMap((group) => group.rows.map((node) => node.session.id))));
    
    setVisibleCount(Math.min(visibleCount, totalRows) + SESSION_PAGE_SIZE);
    if (visibleCount < totalRows) return;
    pending.current = true;
    pageRequested.current = true;
    setRequesting(true);
    try {
      await onLoadMore();
    } catch {
      setPageFailed(true);
    } finally {
      pending.current = false;
      setRequesting(false);
    }
  };

  
  const nonEmptyGroups = groups.filter((g) => g.count > 0);

  if (isLoading && nonEmptyGroups.length === 0)
    return (
      <div
        ref={publishRenderedRows}
        role="status"
        className="session-list-skeleton space-y-2 p-3"
        aria-label={locale === "zh" ? "正在加载会话" : "Loading sessions"}
      >
        {Array.from({ length: 5 }, (_, index) => (
          <div
            key={index}
            className="h-16 rounded-lg bg-secondary/50 animate-pulse"
          />
        ))}
      </div>
    );
  if (nonEmptyGroups.length === 0 && !hasMore && !error) {
    return (
      <div ref={publishRenderedRows} className="session-list-empty">
        { }
        <span className="session-list-empty-label">
          {emptyLabel ?? "No sessions yet"}
        </span>
      </div>
    );
  }

  return (
    <div
      ref={publishRenderedRows}
      className="session-list-groups flex-1 overflow-y-auto pl-2 pr-0.5 py-1"
      id={listId}
      aria-busy={busy}
    >
      {virtualize ? (
        
        
        
        windowRows.length > 0 ? (
          <div
            ref={windowed.viewport}
            className="session-list-window"
            role="region"
            aria-label={label ?? (locale === "zh" ? "会话" : "Sessions")}
            tabIndex={0}
            onKeyDown={windowed.onKeyDown}
            data-total-count={windowRows.length - (showReveal ? 1 : 0)}
          >
            <div
              ref={windowed.content}
              className="session-list-window-space"
              style={{ height: windowed.range.totalHeight }}
            >
              <div
                className="session-list-window-rows"
                style={{ transform: `translateY(${windowed.range.offset}px)` }}
              >
                {windowRows
                  .slice(windowed.range.start, windowed.range.end)
                  .map((row, offset) => {
                    const index = windowed.range.start + offset;
                    return (
                      <div
                        key={row.key}
                        className="session-list-window-row"
                        data-virtual-index={index}
                        data-separated={
                          row.kind === "header" && row.height > (virtualize?.headerHeight ?? 0)
                            ? "true"
                            : undefined
                        }
                        style={{ height: row.height }}
                      >
                        {row.kind === "header" ? (
                          <WindowHeading row={row} onToggleGroup={onToggleGroup} />
                        ) : row.kind === "reveal" ? (
                          <RevealRow
                            label={revealLabel}
                            busy={busy}
                            listId={listId}
                            rowHeight={row.height}
                            onReveal={() => void revealMore()}
                          />
                        ) : (
                          <SessionTreeItem
                            node={row.node}
                            isSelected={row.node.session.id === selectedId}
                            onSelect={onSelect}
                            onToggleExpand={onToggleExpand}
                            onDelete={onDelete}
                            onTogglePin={onTogglePin}
                            onSessionAction={onSessionAction}
                          />
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        ) : null
      ) : visibleGroups.map((g, index) => {
        const rows = g.rows;
        const contentId = `${groupId}-${g.key}`;
        
        
        
        const headed = !hideGroupHeaders && Boolean(g.label);
        const divided =
          !hideGroupHeaders &&
          index > 0 &&
          (headed || Boolean(visibleGroups[index - 1]?.label));
        return (
          <div
            key={g.key}
            className={
              divided
                ? "session-list-section session-list-section--separated"
                : "session-list-section"
            }
          >
            {headed && g.collapsible ? (
              <button
                type="button"
                className="list-section-label session-list-section-toggle w-full cursor-pointer"
                onClick={() => onToggleGroup(g.key)}
                aria-expanded={!g.collapsed}
                aria-controls={contentId}
              >
                <ChevronDown
                  size={13}
                  className="session-list-section-chevron"
                  aria-hidden="true"
                />
                {g.label}
                <GroupStatusDots counts={g.statusCounts} />
                <span className="text-muted-foreground/60">· {g.count}</span>
              </button>
            ) : headed ? (
              <div className="list-section-label session-list-section-label w-full">
                {g.label}
                <GroupStatusDots counts={g.statusCounts} />
                <span className="text-muted-foreground/60">· {g.count}</span>
              </div>
            ) : null}
            <div
              id={contentId}
              className="session-list-section-content"
              data-collapsed={g.collapsed}
              aria-hidden={g.collapsed || undefined}
              inert={g.collapsed}
            >
              <div className="session-list-section-rows">
                {rows.map((n) => (
                  <SessionListReveal
                    key={n.session.id}
                    reveal={revealBaseline !== null && !revealBaseline.has(n.session.id)}
                    reduceMotion={reduceMotion}
                  >
                    <SessionTreeItem
                      node={n}
                      isSelected={n.session.id === selectedId}
                      onSelect={onSelect}
                      onToggleExpand={onToggleExpand}
                      onDelete={onDelete}
                      onTogglePin={onTogglePin}
                      onSessionAction={onSessionAction}
                    />
                  </SessionListReveal>
                ))}
              </div>
            </div>
          </div>
        );
      })}
      {(error || pageFailed) && !busy ? (
        <div
          role="alert"
          className="p-3 text-center text-xs text-muted-foreground"
        >
          <p>
            {locale === "zh"
              ? "加载失败，已保留现有会话"
              : "Loading failed. Existing sessions were kept."}
          </p>
          <button
            type="button"
            onClick={pageRequested.current ? () => void revealMore() : onRetry}
            className="mt-2 underline"
          >
            {locale === "zh" ? "重试" : "Retry"}
          </button>
        </div>
      ) : null}
      
      {!virtualize && showReveal ? (
        <RevealRow
          label={revealLabel}
          busy={busy}
          listId={listId}
          onReveal={() => void revealMore()}
        />
      ) : null}
    </div>
  );
}


function RevealRow({
  label,
  busy,
  listId,
  rowHeight,
  onReveal,
}: {
  label: string;
  busy: boolean;
  listId: string;
  
  rowHeight?: number;
  onReveal: () => void;
}) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onReveal}
      aria-controls={listId}
      className="session-list-expand-more w-full py-3 text-xs text-muted-foreground"
      style={rowHeight === undefined ? undefined : { height: rowHeight, padding: 0 }}
    >
      {label}
    </button>
  );
}
