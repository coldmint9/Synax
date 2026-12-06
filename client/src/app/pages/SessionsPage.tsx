import "../../features/agent-workspace/sessionPerformance.css";
import "../../features/agent-workspace/workPage.css";
import { memo, useCallback, useId, useRef, useState } from "react";
import { Plus } from "@/shared/ui/icons";
import { listen, observeResize } from "../../shared/core/dom";
import { Button } from "@/shared/ui/ui/Button";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useAgentSessionStore } from "../../features/agent-workspace/state/agentSessionStore";
import { useSessionDetailPolling } from "../../features/agent-workspace/useSessionDetailPolling";
import { useSessionLiveStream } from "../../features/agent-workspace/useSessionLiveStream";
import { hasRunRealtimeObservation } from "../../adapters/transport/runRealtime";
import { useLocale } from "../../shared/hooks/useLocale";
import { WorkQuickActions } from "../../features/agent-workspace/WorkQuickActions";
import { SessionTranscript } from "../../features/agent-workspace/SessionTranscript";
import { AgentCommandRail } from "../../features/agent-workspace/AgentCommandRail";

import { SessionWorkspacePanel } from "../../features/agent-workspace/SessionWorkspacePanel";
import { WorkspaceTabStrip } from "../../features/agent-workspace/WorkspaceChromeControls";
import { useWorkspaceConversationFocus } from "../../features/agent-workspace/useWorkspaceConversationFocus";
import { WorkspaceWidgetDock } from "../../features/agent-workspace/WorkspaceWidgetDock";
import { SubagentConversationPanel } from "../../features/agent-workspace/SubagentConversationPanel";
import { SideChatPanel } from "../../features/agent-workspace/SideChatPanel";
import { SideChatPill } from "../../features/agent-workspace/SideChatPill";
import { discoverSideChatSession } from "../../features/agent-workspace/sideChatDiscovery";
import { SessionListPanel } from "../../features/agent-workspace/SessionListPanel";
import { useSidebarView } from "../../features/agent-workspace/sidebarView";
import { SessionComposer } from "../../features/agent-workspace/SessionComposer";
import { useSessionRouteSync } from "../../features/agent-workspace/useSessionRouteSync";
import { loadSessionLastVisit } from "../../features/agent-workspace/sessionLastVisit";
import { useSwitchTransition } from "../../features/agent-workspace/useSwitchTransition";
import { useWorkspaceSwitchReadiness } from "../../features/agent-workspace/useWorkspaceSwitchReadiness";
import {
  isBareSessionsPath,
  isNewSessionPath,
  newSessionPath,
} from "../../features/agent-workspace/sessionRoutes";
import type { SessionListView } from "../../features/agent-workspace/sessionBuckets";
import {
  DEFAULT_WORKSPACE_ID,
  useSessionWorkspace,
  useSessionWorkspaceStore,
} from "../../features/agent-workspace/state/sessionWorkspaceStore";
import {
  SessionSidePanel,
  type SessionSidePanelView,
} from "../../features/agent-workspace/SessionSidePanel";
import { useRightPanelHomeStore } from "../../features/agent-workspace/state/rightPanelHomeStore";
import {
  SuperWorkflowBoard,
  useBackgroundTaskCounts,
} from "../../features/agent-workspace/super-coding/SuperWorkflowBoard";
import {
  MAIN_CONTENT_MIN,
  useResizablePanel,
} from "../../features/agent-workspace/useResizablePanel";
import { useMediaQuery } from "../../shared/hooks/useMediaQuery";
import { useWorkbenchShell } from "../layouts/WorkbenchShellContext";

const LEFT_PANEL_DEFAULT = 260;
const LEFT_PANEL_MIN = 210;
const LEFT_PANEL_MAX = 420;
const RIGHT_PANEL_DEFAULT = 300;
const RIGHT_PANEL_MIN = 240;
const RIGHT_PANEL_MAX = 960;
const LEFT_PANEL_STORAGE_KEY = "synax-sessions-left-panel";
const RIGHT_PANEL_STORAGE_KEY = "synax-sessions-right-panel";

export default memo(function SessionsPage() {
  useSessionDetailPolling();
  const { t, locale } = useLocale();
  const { integratedSessions } = useWorkbenchShell();
  const sidePanelId = useId();
  const navigate = useNavigate();
  const { projectId = "" } = useParams();
  const leftPanel = useResizablePanel(
    "left",
    LEFT_PANEL_DEFAULT,
    LEFT_PANEL_MIN,
    LEFT_PANEL_MAX,
    LEFT_PANEL_STORAGE_KEY,
  );
  const widgetPanel = useResizablePanel(
    "right",
    RIGHT_PANEL_DEFAULT,
    RIGHT_PANEL_MIN,
    RIGHT_PANEL_MAX,
    RIGHT_PANEL_STORAGE_KEY,
  );
  const subagentPanel = useResizablePanel(
    "right",
    RIGHT_PANEL_DEFAULT,
    RIGHT_PANEL_MIN,
    RIGHT_PANEL_MAX,
    "synax-sessions-subagent-panel",
  );
  const sideChatPanel = useResizablePanel(
    "right",
    RIGHT_PANEL_DEFAULT,
    RIGHT_PANEL_MIN,
    RIGHT_PANEL_MAX,
    "synax-sessions-side-chat-panel",
  );
  const [sidebarView, setSidebarView] = useSidebarView();
  const location = useLocation();
  const listView: SessionListView = location.pathname.includes(
    "/sessions/workflows",
  )
    ? "workflow"
    : "sessions";

  useSessionRouteSync(listView, projectId);

  
  const setActiveWorkspace = useSessionWorkspaceStore(
    (store) => store.setActiveWorkspace,
  );
  
  
  const workspaceSyncRef = useRef<string | null>(null);

  
  const pageRootRef = useRef<HTMLDivElement>(null);
  const routeSessionId = new URLSearchParams(location.search).get("session");
  const awaitingReplay =
    listView === "sessions" &&
    !routeSessionId &&
    isBareSessionsPath(location.pathname, projectId) &&
    Boolean(loadSessionLastVisit(projectId));
  const routeSettled = !awaitingReplay;
  const workspaceReady = useWorkspaceSwitchReadiness(
    pageRootRef,
    projectId,
    routeSessionId,
    routeSettled,
  );
  const workspaceSwitching = useSwitchTransition(
    projectId || null,
    Boolean(projectId),
    workspaceReady,
  );
  
  const conversationSwitchProps = {
    "data-conversation-switch": workspaceSwitching ? "true" : undefined,
    inert: workspaceSwitching,
    "aria-busy": workspaceSwitching || undefined,
  };

  const [historyReading, setHistoryReading] = useState(false);
  const agentSessionId = useAgentSessionStore((s) => s.selectedSessionId);
  const homeTab = useRightPanelHomeStore((s) => s.tab);
  const setHomeTab = useRightPanelHomeStore((s) => s.setTab);
  const expandToken = useRightPanelHomeStore((s) => s.expandToken);
  const backgroundTasks = useBackgroundTaskCounts(agentSessionId);
  
  
  const hasBackgroundTasks = backgroundTasks.total > 0;
  useWorkspaceConversationFocus(agentSessionId);
  const agentPanelOpen = useAgentSessionStore((s) => s.panelOpen);
  const agentSessionStatus = useAgentSessionStore((s) => {
    const id = s.selectedSessionId;
    return id
      ? s.sessions.find((session) => session.id === id)?.status
      : undefined;
  });
  const agentSession = useAgentSessionStore((s) => {
    const id = s.selectedSessionId;
    return id ? s.sessions.find((session) => session.id === id) : undefined;
  });
  const workspaceState = useSessionWorkspace(agentSessionId);
  const selectedSubagent = workspaceState.subagent;
  const subagentFullscreen = Boolean(selectedSubagent?.fullscreen);
  const sideChatState = workspaceState.sideChat;
  const sideChatOpen = Boolean(sideChatState?.open);
  const sideChatSessionId = sideChatState?.sessionId ?? null;
  const [layoutWidth, setLayoutWidth] = useState(0);
  
  
  
  const attachLayout = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const measure = () => setLayoutWidth(node.clientWidth);
    const stopResize = observeResize(node, measure);
    const stopWindowResize = listen(window, "resize", measure);
    return () => {
      stopResize?.();
      stopWindowResize?.();
    };
  }, []);
  const rightPanelMax =
    layoutWidth > 0
      ? Math.min(
          RIGHT_PANEL_MAX,
          Math.max(RIGHT_PANEL_MIN, layoutWidth - MAIN_CONTENT_MIN),
        )
      : RIGHT_PANEL_MAX;
  const hasWorkspaceContent = Boolean(workspaceState.activeTabId);
  
  const hasWorkspaceTabs = workspaceState.tabs.length > 0;
  const wideWorkspace = useMediaQuery("(min-width: 1280px)");
  const narrowWorkspace = useMediaQuery("(max-width: 767px)");
  
  
  const wideWorkspaceSyncRef = useRef<boolean | null>(null);
  const narrowWorkspaceSyncRef = useRef<boolean | null>(null);
  const expandTokenSyncRef = useRef<number | null>(null);

  
  const liveSession =
    agentPanelOpen &&
    agentSessionId &&
    (hasRunRealtimeObservation(agentSessionId) ||
      agentSessionStatus === "running" ||
      agentSessionStatus === "waiting_permission" ||
      agentSessionStatus === "waiting_input")
      ? agentSessionId
      : null;
  useSessionLiveStream(liveSession);

  const isNewDraft =
    listView === "sessions" && isNewSessionPath(location.pathname);
  const showTranscript = Boolean(agentPanelOpen && agentSessionId);
  const workspaceFullscreen =
    showTranscript &&
    hasWorkspaceContent &&
    workspaceState.presentation === "focus";
  const canCreateSession = listView === "sessions" && Boolean(projectId);

  
  
  const subagentCollapseRef = useRef<string | null>(null);

  
  
  
  const sideChatDiscoveryRef = useRef<string | null>(null);

  const sideChatVisible = Boolean(
    showTranscript &&
    sideChatOpen &&
    agentSession &&
    !workspaceFullscreen &&
    !selectedSubagent,
  );
  const sideChatPillVisible = Boolean(
    showTranscript &&
      sideChatSessionId &&
      !sideChatOpen &&
      agentSession &&
      !workspaceFullscreen &&
      !selectedSubagent,
  );
  const openSideChat = useCallback(() => {
    if (!agentSessionId || !agentSession) return;
    useSessionWorkspaceStore.getState().openSideChat(agentSessionId);
  }, [agentSession, agentSessionId]);
  const collapseSideChat = useCallback(() => {
    if (!agentSessionId) return;
    useSessionWorkspaceStore.getState().collapseSideChat(agentSessionId);
    
    requestAnimationFrame(() => {
      pageRootRef.current
        ?.querySelector<HTMLElement>('[data-side-chat-pill="true"]')
        ?.focus({ preventScroll: true });
    });
  }, [agentSessionId]);
  const sideChatReady = useCallback(
    (sessionId: string) => {
      if (agentSessionId)
        useSessionWorkspaceStore
          .getState()
          .attachSideChat(agentSessionId, sessionId);
    },
    [agentSessionId],
  );
  const sideChatMissing = useCallback(() => {
    if (agentSessionId)
      useSessionWorkspaceStore.getState().forgetSideChat(agentSessionId);
  }, [agentSessionId]);

  const homePanel = {
    width: Math.min(widgetPanel.width, rightPanelMax),
    collapsed: widgetPanel.collapsed,
    resizing: widgetPanel.resizing,
    onResize: widgetPanel.startResize,
    onResizeKeyDown: widgetPanel.resizeWithKeyboard,
  };
  const sidePanelViews: SessionSidePanelView[] = [
    {
      id: "widgets",
      label: locale === "zh" ? "工作组件" : "Work widgets",
      group: "home",
      ...homePanel,
      content: (
        <WorkspaceWidgetDock sessionId={agentSessionId} />
      ),
    },
  ];
  if (hasBackgroundTasks)
    sidePanelViews.push({
      id: "workflows",
      label: locale === "zh" ? "后台任务" : "Background tasks",
      group: "home",
      badge: backgroundTasks.live || undefined,
      ...homePanel,
      content: <SuperWorkflowBoard sessionId={agentSessionId} />,
    });
  if (selectedSubagent && agentSessionId)
    sidePanelViews.push({
      id: "subagent",
      label: locale === "zh" ? "子代理会话" : "Subagent conversation",
      width: Math.min(subagentPanel.width, rightPanelMax),
      fullscreen: subagentFullscreen,
      resizing: subagentPanel.resizing,
      onResize: subagentPanel.startResize,
      onResizeKeyDown: subagentPanel.resizeWithKeyboard,
      content: (
        <SubagentConversationPanel
          ownerSessionId={agentSessionId}
          sessionId={selectedSubagent.sessionId}
          title={selectedSubagent.title}
        />
      ),
    });
  if (sideChatOpen && agentSession)
    sidePanelViews.push({
      id: "side-chat",
      label: t("sideChatTitle"),
      width: Math.min(sideChatPanel.width, rightPanelMax),
      resizing: sideChatPanel.resizing,
      onResize: sideChatPanel.startResize,
      onResizeKeyDown: sideChatPanel.resizeWithKeyboard,
      content: (
        <SideChatPanel
          key={agentSession.id}
          parentSession={agentSession}
          sideChatId={sideChatSessionId}
          onCollapse={collapseSideChat}
          onSessionReady={sideChatReady}
          onSessionMissing={sideChatMissing}
          onDeleted={sideChatMissing}
        />
      ),
    });
  const activeSidePanelId = selectedSubagent
    ? "subagent"
    : sideChatVisible
      ? "side-chat"
      : !workspaceFullscreen
        ? 
          
          hasBackgroundTasks
          ? homeTab
          : "widgets"
        : null;
  const activeSidePanel = sidePanelViews.find(
    (view) => view.id === activeSidePanelId,
  );
  const sidePanelFullscreen = Boolean(activeSidePanel?.fullscreen);
  







  const syncPageRoot = (node: HTMLDivElement | null) => {
    pageRootRef.current = node;
    if (!node) return;

    const workspaceId = projectId || DEFAULT_WORKSPACE_ID;
    if (workspaceSyncRef.current !== workspaceId) {
      workspaceSyncRef.current = workspaceId;
      setActiveWorkspace(workspaceId);
    }

    if (wideWorkspaceSyncRef.current !== wideWorkspace) {
      wideWorkspaceSyncRef.current = wideWorkspace;
      widgetPanel.setCollapsed(!wideWorkspace);
    }
    if (expandTokenSyncRef.current !== expandToken) {
      expandTokenSyncRef.current = expandToken;
      if (expandToken > 0) widgetPanel.setCollapsed(false);
    }
    if (narrowWorkspaceSyncRef.current !== narrowWorkspace) {
      narrowWorkspaceSyncRef.current = narrowWorkspace;
      if (narrowWorkspace) leftPanel.setCollapsed(true);
    }

    const subagentSyncKey =
      agentSessionId && selectedSubagent
        ? `${agentSessionId}\u0000${selectedSubagent.sessionId}`
        : null;
    if (subagentCollapseRef.current !== subagentSyncKey) {
      subagentCollapseRef.current = subagentSyncKey;
      if (agentSessionId && selectedSubagent)
        useSessionWorkspaceStore.getState().collapseSideChat(agentSessionId);
    }

    const discoveryKey =
      showTranscript && agentSessionId && !sideChatState
        ? agentSessionId
        : null;
    if (sideChatDiscoveryRef.current !== discoveryKey) {
      sideChatDiscoveryRef.current = discoveryKey;
      if (discoveryKey) discoverSideChatSession(discoveryKey);
    }
  };

  return (
    <div
      ref={syncPageRoot}
      className="agent-page-shell work-page relative flex h-full min-h-0"
      data-subagent={showTranscript && selectedSubagent ? "true" : undefined}
      data-side-panel={activeSidePanel ? "true" : undefined}
    >
      <>
        {!integratedSessions && <aside
          className={`session-panel-host session-panel-host--left relative shrink-0 ${leftPanel.collapsed ? "overflow-visible" : "overflow-hidden"}`}
          hidden={workspaceFullscreen || sidePanelFullscreen}
          data-collapsed={leftPanel.collapsed ? "true" : undefined}
          data-resizing={leftPanel.resizing ? "true" : undefined}
          style={{ width: leftPanel.collapsed ? 0 : leftPanel.width }}
        >
          <div
            className="h-full"
            inert={leftPanel.collapsed}
            aria-hidden={leftPanel.collapsed}
            style={{ width: leftPanel.width }}
          >
            <SessionListPanel
              listView={listView}
              projectId={projectId}
              onTogglePanel={() => leftPanel.setCollapsed((value) => !value)}
              collapsed={leftPanel.collapsed}
              toolbarVisible={!workspaceFullscreen && !sidePanelFullscreen}
              sidebarView={sidebarView}
              onSidebarViewChange={(view) => {
                setSidebarView(view);
                leftPanel.setCollapsed(false);
              }}
              hideHeaderActions
            />
            <div
              className="session-panel-resizer session-panel-resizer--left"
              onPointerDown={leftPanel.startResize}
              role="separator"
              aria-orientation="vertical"
            />
          </div>
        </aside>}

        {showTranscript ? (
          <div
            ref={attachLayout}
            className="work-session-layout"
            data-side-panel-fullscreen={
              sidePanelFullscreen ? "true" : undefined
            }
          >
            <div
              {...conversationSwitchProps}
              className={`work-content-layout min-w-0 flex-1 flex-col overflow-hidden ${sidePanelFullscreen ? "hidden" : "flex"}`}
            >
              {hasWorkspaceTabs && agentSessionId ? (
                <WorkspaceTabStrip sessionId={agentSessionId} />
              ) : null}
              {
}
              <div className="work-conversation-surface">
                <div
                  hidden={hasWorkspaceContent}
                  className={
                    hasWorkspaceContent
                      ? "hidden"
                      : "flex min-h-0 flex-1 flex-col"
                  }
                >
                  <SessionTranscript
                    active={!hasWorkspaceContent}
                    onReadingHistoryChange={setHistoryReading}
                  />
                </div>
                {hasWorkspaceContent && (
                  <SessionWorkspacePanel
                    sessionId={agentSessionId}
                    mode="content"
                  />
                )}
                <div className="work-edge-tabs">
                  {sideChatPillVisible ? (
                    <SideChatPill onOpen={openSideChat} />
                  ) : null}
                </div>
              </div>
              {agentSessionId ? (
                <AgentCommandRail
                  hidden={hasWorkspaceContent || sidePanelFullscreen}
                  sessionId={agentSessionId}
                  readingHistory={historyReading}
                  projectId={projectId}
                  focus={false}
                  onOpenSideChat={openSideChat}
                />
              ) : null}
            </div>
            <SessionSidePanel
              id={sidePanelId}
              views={sidePanelViews}
              activeViewId={activeSidePanelId}
              minWidth={RIGHT_PANEL_MIN}
              maxWidth={rightPanelMax}
              onSelectView={(id) => {
                if (id === "widgets" || id === "workflows") setHomeTab(id);
              }}
            />
          </div>
        ) : isNewDraft ? (
          <div
            {...conversationSwitchProps}
            className="work-content-layout flex min-w-0 flex-1 flex-col overflow-hidden"
          >
            <SessionComposer projectId={projectId} layout="centered" />
          </div>
        ) : (
          <div
            {...conversationSwitchProps}
            className="work-content-layout flex min-w-0 flex-1 flex-col items-center justify-center gap-4 px-6 text-center"
          >
            <p className="text-sm text-muted-foreground">
              {canCreateSession
                ? t("sessionSelectOrCreate")
                : t("sessionSelectHint")}
            </p>
            {canCreateSession ? (
              <Button
                variant="secondary"
                size="sm"
                className="gap-1.5"
                onClick={() => navigate(newSessionPath(projectId))}
              >
                <Plus size={14} />
                {t("sessionNew")}
              </Button>
            ) : null}
          </div>
        )}
      </>
      {showTranscript && !selectedSubagent && !sideChatVisible ? (
        <WorkQuickActions
          expanded={
            (activeSidePanelId === "widgets" ||
              activeSidePanelId === "workflows") &&
            !widgetPanel.collapsed
          }
          controlsId={sidePanelId}
          onToggle={() => {
            if (workspaceFullscreen && agentSessionId) {
              useSessionWorkspaceStore.getState().exitFocus(agentSessionId);
              widgetPanel.setCollapsed(false);
            } else {
              widgetPanel.setCollapsed((value) => !value);
            }
          }}
        />
      ) : null}
    </div>
  );
});
