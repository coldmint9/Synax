import { useRef } from "react";
import { Archive, ArrowLeft, PanelLeftClose, Search, X } from "@/shared/ui/icons";
import { SquarePen } from "lucide-react";
import { Button } from "@/shared/ui/ui/Button";
import { useLocale } from "../../shared/hooks/useLocale";
import { SessionListViewToggles } from "./SessionListViewToggles";
import type { SessionListView } from "./sessionBuckets";

interface Props {
  listView: SessionListView;
  workflowCount: number;
  hasMoreSessions?: boolean;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onClearInactive: () => void;
  onNewSession?: () => void;
  isCreatingSession?: boolean;
  onOpenWorkflows?: () => void;
  onBackToSessions?: () => void;
  onCollapsePanel?: () => void;
  hideHeaderActions?: boolean;
}


export function SessionListHeader({
  listView,
  workflowCount,
  hasMoreSessions = false,
  searchQuery,
  onSearchChange,
  onClearInactive,
  onNewSession,
  isCreatingSession = false,
  onOpenWorkflows,
  onBackToSessions,
  onCollapsePanel,
  hideHeaderActions = false,
}: Props) {
  const { t, locale } = useLocale();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const isWorkflowView = listView === "workflow";
  const hasSearchQuery = searchQuery.length > 0;
  
  const clusteringPaused = searchQuery.trim().length > 0;

  return (
    <div
      className="session-list-header px-3 pt-3 pb-2 border-b border-border/20 space-y-2"
      data-list-view={listView}
      data-header-actions-hidden={hideHeaderActions ? "true" : undefined}
    >
      {isWorkflowView ? (
        <button
          type="button"
          onClick={onBackToSessions}
          className="session-list-back flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft size={12} />
          {t("sessionBackToList")}
        </button>
      ) : null}

      <div className="session-list-titlebar-row flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-0.5">
          {isWorkflowView && (
            <span className="min-w-0 truncate text-sm font-bold tracking-tight text-foreground">
              {t("sessionWorkflowTitle")}
            </span>
          )}
          {onCollapsePanel ? (
            <button
              type="button"
              onClick={onCollapsePanel}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
              aria-label={t("appCollapseSidebar")}
              title={t("appCollapseSidebar")}
            >
              <PanelLeftClose size={14} />
            </button>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {!isWorkflowView && onNewSession ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 min-w-0 gap-2 px-2 text-[11px] font-semibold text-foreground"
              onClick={onNewSession}
              disabled={isCreatingSession}
            >
              <SquarePen
                size={14}
                className={isCreatingSession ? "animate-pulse" : ""}
              />
              {t("sessionNewChat")}
            </Button>
          ) : null}
          <Button
            iconOnly
            variant="ghost"
            size="sm"
            className="h-7 w-7 min-w-0 text-muted-foreground hover:text-foreground"
            onClick={onClearInactive}
            aria-label={t("sessionClearInactive")}
          >
            <Archive size={14} />
          </Button>
        </div>
      </div>

      <div className="flex min-w-0 items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search
            size={12}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/50 pointer-events-none"
          />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label={
              locale === "zh" ? "搜索会话关键词" : "Search conversation keywords"
            }
            placeholder={
              locale === "zh"
                ? "搜索当前工作区会话全文…"
                : "Search workspace conversations…"
            }
            maxLength={256}
            className={`w-full h-7 pl-7 text-[11px] bg-secondary/40 border border-border/30 rounded-md text-foreground placeholder:text-muted-foreground/40 outline-none focus:border-accent/40 focus:bg-secondary/60 transition-colors ${
              hasSearchQuery ? "pr-7" : "pr-2.5"
            }`}
          />
          {hasSearchQuery ? (
            <button
              type="button"
              onClick={() => {
                onSearchChange("");
                searchInputRef.current?.focus();
              }}
              aria-label={t("sessionSearchClear")}
              title={t("sessionSearchClear")}
              className="absolute right-1 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-background/70 hover:text-foreground"
            >
              <X size={11} />
            </button>
          ) : null}
        </div>
        <SessionListViewToggles
          className="shrink-0"
          showCluster={!isWorkflowView}
          clusterDisabled={clusteringPaused}
        />
      </div>

      {!isWorkflowView && workflowCount > 0 ? (
        <button
          type="button"
          onClick={onOpenWorkflows}
          className="w-full rounded-md border border-border/30 bg-secondary/20 px-2.5 py-1.5 text-left text-[10px] text-muted-foreground transition-colors hover:border-border/50 hover:bg-secondary/40 hover:text-foreground"
        >
          {hasMoreSessions
            ? t("sessionWorkflowTitle")
            : t("sessionOpenWorkflows", { count: workflowCount })}
        </button>
      ) : null}
    </div>
  );
}
