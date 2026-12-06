import { useApiConnectivityStore } from "../../shared/lib/apiConnectivity";
import { SearchHighlight } from "../../shared/ui/SearchHighlight";
import { SessionListTitle } from "./SessionListTitle";
import { isSessionCompactionRunning } from "./sessionComposerState";
import { SessionAutoResumeIndicator } from "./SessionAutoResumeIndicator";
import {
  useAutoResumeStore,
  useSessionAutoResume,
} from "./state/autoResumeStore";
import { memo, useMemo } from "react";
import { ChevronDown, ChevronRight, MoreHorizontal, AlertTriangle, WifiOff } from "@/shared/ui/icons";
import { copyTextToClipboard } from "../../adapters/electron/clipboard";
import { useNotificationStore } from "../../shared/state/notificationStore";
import { useContextMenu } from "../../shared/ui/context-menu/ContextMenuProvider";
import { useLocale } from "../../shared/hooks/useLocale";
import { useShellStore } from "../../shared/state/shellStore";
import { describeRunFailure } from "../../shared/lib/runFailure";
import type { SessionTreeNode } from "./useSessionList";
import { sessionStatusDot } from "./sessionStatusDot";
import { sessionAutoWakeable, sessionBackgroundOnly } from "./sessionBackgroundActivity";
import { useLiveBackgroundTasks, useLiveSuperRun } from "./state/sessionBackgroundTaskIndex";
import { useSessionReadMarkers } from "./sessionReadMarkers";
import {
  isSessionUnread,
  useAgentSessionStore,
} from "./state/agentSessionStore";
import {
  resolveSessionUserInput,
  useSessionDisplayTitle,
} from "./useSessionDisplayTitle";
import { getSubagentName } from "./SubagentIdentity";
import { useSubagentActivity } from "./useSubagentActivity";
import { isForkedSession } from "./sessionForks";
import type { SessionAction, SessionActionTarget } from "./SessionActionsDialog";

const DOT: Record<string, string> = {
  running: "bg-run",
  stopping: "bg-run",
  completed: "bg-success",
  failed: "bg-destructive",
  waiting_permission: "bg-warning",
  waiting_input: "bg-warning",
  interrupted: "bg-warning/60",
  paused: "bg-warning/60",
  queued: "bg-muted-foreground/60",
  cancelled: "bg-muted-foreground/40",
};

interface Props {
  node: SessionTreeNode;
  isSelected: boolean;
  onSelect: (id: string) => void;
  onToggleExpand: (id: string) => void;
  onDelete?: (id: string) => void;
  onCancel?: (id: string) => void;
  onTogglePin?: (id: string) => void | Promise<void>;
  onSessionAction?: (kind: SessionAction, session: SessionActionTarget) => void;
}

function SessionPreview({ session }: { session: SessionTreeNode["session"] }) {
  const { locale } = useLocale();
  
  const messages = useAgentSessionStore((state) =>
    state.selectedSessionId === session.id
      ? state.messages
      : state.sessionDetailCache[session.id]?.messages,
  );
  const latestMessage = useMemo(() => {
    for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
      const message = messages![i];
      if (message.sessionId !== session.id || !message.content.trim()) continue;
      if (message.role === "assistant") return message.content;
    }
    return "";
  }, [messages, session.id]);
  const preview = (
    latestMessage ||
    describeRunFailure(session.resultSummary, locale) ||
    describeRunFailure(session.blockedReason, locale) ||
    resolveSessionUserInput(session) ||
    session.prompt
  )
    .replace(/\s+/g, " ")
    .trim();

  return (
    <span className="session-list-preview" title={preview}>
      {preview || "\u00a0"}
    </span>
  );
}

export const SessionTreeItem = memo(function SessionTreeItem({
  node,
  isSelected,
  onSelect,
  onToggleExpand,
  onDelete,
  onTogglePin,
  onSessionAction,
}: Props) {
  const { t, locale } = useLocale();
  const displayMode = useShellStore(
    (state) => state.preferences.sessionListDisplayMode,
  );
  const { session, depth, children } = node;
  
  
  const forked = isForkedSession(session);
  const displayTitle = useSessionDisplayTitle(session);
  const title = depth > 0 && !forked ? getSubagentName(session) : displayTitle;
  const pinned = session.sessionMetadata?.pinned === true;
  const hasKids = children.length > 0;
  
  
  const forkGroup = hasKids;
  
  const unavailable = session.unavailable === true || !session.unavailable
    ? null
    : session.unavailable;
  const unavailableTitle = session.unavailable
    ? unavailable?.kind === "import_failed"
      ? t("sessionUnavailableImportFailed")
      : t("sessionUnavailable")
    : "";
  const repairable = unavailable?.kind === "corrupt" || unavailable?.kind === "blob_missing";
  const connected = useApiConnectivityStore(s => s.browserOnline && s.apiReachable !== "unreachable");
  
  const compacting = isSessionCompactionRunning(session);
  
  
  
  const liveBackgroundTasks = useLiveBackgroundTasks(session.id);
  
  
  const liveSuperRun = useLiveSuperRun(session.id);
  const isRunning =
    compacting || session.status === "running" || session.status === "stopping";
  
  const readMarkers = useSessionReadMarkers(session.projectId);
  const unread = isSessionUnread(session, readMarkers);
  
  const showStatusDot =
    sessionStatusDot({ status: session.status, unread, compacting }) !== null;
  const needsUserInput = session.status === "waiting_input";
  
  const subagents = useSubagentActivity(session, depth === 0 || forked);
  const subagentLabel =
    subagents.length > 0
      ? t("sessionSubagentsRunning", { count: subagents.length })
      : "";
  const subagentTitle =
    subagents.length > 0
      ? `${subagentLabel} · ${subagents
          .slice(0, 3)
          .map(getSubagentName)
          .join(locale === "zh" ? "、" : ", ")}${subagents.length > 3 ? " …" : ""}`
      : "";
  
  
  
  const backgroundOnly = sessionBackgroundOnly(session, {
    liveSubagents: subagents.length,
    liveBackgroundTasks,
    liveSuperRun,
    compacting,
  });
  const autoWake = sessionAutoWakeable(session, { liveBackgroundTasks, compacting });
  const liveRun = isRunning && connected && !backgroundOnly;
  
  const autoResume = useSessionAutoResume(session.id);
  const menu = useContextMenu(() => ({
    label: title,
    entries: [
      ...(!session.unavailable
        ? [
            {
              type: "action",
              id: "open",
              label: t("contextOpen"),
              run: () => onSelect(session.id),
            } as const,
          ]
        : []),
      {
        type: "action",
        id: "copy-id",
        label: t("contextCopySessionId"),
        run: async () => {
          if (!(await copyTextToClipboard(session.id)))
            throw new Error(t("contextCopyFailed"));
          useNotificationStore
            .getState()
            .push({
              type: "success",
              message: t("contextCopied"),
              duration: 1800,
            });
        },
      },
      ...(autoResume
        ? [
            {
              type: "action",
              id: "dismiss-auto-resume",
              label: t("sessionAutoResumeDismiss"),
              restoreFocus: false,
              run: () => void useAutoResumeStore.getState().dismiss(session.id),
            } as const,
          ]
        : []),
      ...(onSessionAction ? [
        ...(repairable ? [
          { type: "action", id: "repair", label: t("sessionRepair"), restoreFocus: false,
            run: () => onSessionAction("repair", session) } as const,
        ] : []),
        ...(!session.unavailable ? [
          { type: "action", id: "fork-full", label: locale === "zh" ? "全量 Fork 新会话" : "Fork entire conversation", restoreFocus: false,
            run: () => onSessionAction("fork", session) } as const,
          { type: "action", id: "rename", label: locale === "zh" ? "重命名" : "Rename", restoreFocus: false,
            run: () => onSessionAction("rename", session) } as const,
        ] : []),
      ] : []),
      ...(onTogglePin && !session.unavailable
        ? [
            {
              type: "action",
              id: "pin",
              label: pinned
                ? locale === "zh"
                  ? "取消置顶"
                  : "Unpin"
                : locale === "zh"
                  ? "置顶"
                  : "Pin",
              run: () => onTogglePin(session.id),
            } as const,
          ]
        : []),
      ...(onDelete
        ? [
            { type: "separator" } as const,
            {
              type: "action",
              id: "archive",
              label: t("sessionDelete"),
              restoreFocus: false,
              run: () => onDelete(session.id),
            } as const,
          ]
        : []),
      ...(onSessionAction ? [
        ...(!onDelete ? [{ type: "separator" } as const] : []),
        { type: "action", id: "delete-permanently", label: locale === "zh" ? "永久删除" : "Delete permanently", danger: true, restoreFocus: false,
          run: () => onSessionAction("delete", session) } as const,
      ] : []),
    ],
  }));

  return (
    <div
      className={`session-list-item${isSelected ? " session-list-item--active" : ""}${depth > 0 ? " session-list-item--child" : ""}${displayMode === "title" || forkGroup ? " session-list-item--title-only" : ""}${forkGroup ? " session-list-item--fork-parent" : ""}`}
      style={{ marginLeft: `${Math.min(depth, 4) * 12 + (depth > 0 && forked ? 14 : 0)}px` }}
      data-tree-last={depth > 0 && node.isLastChild ? "true" : undefined}
      data-depth={node.depth}
      data-unread={unread || undefined}
      data-running={liveRun || undefined}
      data-fork={forked || undefined}
      data-descendant-active={node.descendantSelected || undefined}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {hasKids && (
        <button
          type="button"
          className="session-list-expand"
          onClick={() => onToggleExpand(session.id)}
          aria-label={t(node.expanded ? "sessionCollapse" : "sessionExpand")}
          aria-expanded={node.expanded}
        >
          {node.expanded ? (
            <ChevronDown size={12} />
          ) : (
            <ChevronRight size={12} />
          )}
        </button>
      )}
      <button
        type="button"
        className="session-list-select"
        onClick={() => onSelect(session.id)}
        disabled={Boolean(session.unavailable)}
        aria-current={isSelected ? "true" : undefined}
        aria-description={forked && depth > 0 ? t("sessionForkChild") : undefined}
      >
        <SessionListTitle
          title={title}
          query={node.searchQuery}
          terms={node.searchTerms}
          suffix={
            <>
              {needsUserInput && (
                <span className="session-list-needs-input">
                  {t("sessionNeedsUserInput")}
                </span>
              )}
              {compacting && (
                <span className="session-list-compacting">
                  {t("sessionCompacting")}
                </span>
              )}
              {subagents.length > 0 && (
                <span
                  className="session-list-subagents"
                  role="img"
                  aria-label={subagentLabel}
                  title={subagentTitle}
                >
                  <span
                    className="session-list-subagents-dot"
                    aria-hidden="true"
                  />
                  {subagentLabel}
                </span>
              )}
            </>
          }
        />
        {depth === 0 && !forkGroup ? (
          <span
            className="session-list-preview-reveal"
            data-expanded={node.searchSnippet !== undefined || displayMode === "preview"}
            aria-hidden={node.searchSnippet === undefined && displayMode !== "preview"}
          >
            <span className="session-list-preview-reveal-content">
              {node.searchSnippet !== undefined ? (
                <span
                  className="session-list-preview session-list-preview--search"
                  title={node.searchSnippet}
                >
                  <SearchHighlight
                    text={node.searchSnippet}
                    query={node.searchQuery}
                    terms={node.searchTerms}
                  />
                </span>
              ) : (
                <SessionPreview session={session} />
              )}
            </span>
          </span>
        ) : null}
      </button>
      
      <span
        className="session-list-indicator session-list-status"
        aria-hidden={
          session.unavailable || liveRun || backgroundOnly || autoWake || (!isRunning && autoResume)
            ? undefined
            : "true"
        }
      >
        {session.unavailable ? (
          <span role="img" aria-label={unavailableTitle} title={unavailableTitle}>
            <AlertTriangle size={14} aria-hidden="true" />
          </span>
        ) : isRunning && !connected ? (
          <WifiOff size={14} aria-label={locale === "zh" ? "连接中断，状态待确认" : "Disconnected; status unconfirmed"} />
        ) : !isRunning && autoResume ? (
          <SessionAutoResumeIndicator item={autoResume} />
        ) : autoWake ? (
          <span
            className="session-list-dot session-list-dot--auto-wake"
            role="img"
            aria-label={t("sessionAutoWakePending")}
            title={t("sessionAutoWakePending")}
          />
        ) : backgroundOnly ? (
          <span
            className="session-list-dot session-list-dot--background"
            role="img"
            aria-label={t("sessionBackgroundTasksRunning")}
            title={t("sessionBackgroundTasksRunning")}
          />
        ) : isRunning ? (
          <span className="session-list-dot session-list-dot--run" role="img" aria-label={t("workspaceStatusRunning")} />
        ) : showStatusDot ? (
          <span
            className={`session-list-dot ${DOT[session.status] ?? "bg-muted-foreground/50"}`}
          />
        ) : null}
      </span>
      <button
        type="button"
        className="session-list-delete"
        aria-label={t("contextMoreActions")}
        aria-haspopup="menu"
        onClick={(event) => menu.openFromAnchor(event.currentTarget)}
      >
        <MoreHorizontal size={13} />
      </button>
    </div>
  );
});
