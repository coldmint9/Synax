import { setSessionHistoryReading } from "./state/sessionTailWindow";
import { useLocale } from "../../shared/hooks/useLocale";
import { useTranscriptScroll } from "./useTranscriptScroll";
import { useTranscriptReveal } from "./useTranscriptReveal";
import { useSwitchTransition } from "./useSwitchTransition";
import { useTranscriptRenderPending } from "./useTranscriptRenderPending";
import { useOlderTranscriptHistory } from "./useOlderTranscriptHistory";
import { useCallback, useMemo, useRef } from "react";
import {
  projectPendingSubmission,
  usePendingSubmissionStore,
} from "./state/pendingSubmissionStore";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { RetryIndicator } from "./RetryIndicator";
import { hasDisplayableReasoning } from "./activityText";
import { hasStreamingText } from "./streamingLiveBlocks";
import { useShallow } from "zustand/react/shallow";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { AgentConversationView } from "./AgentConversationView";
import { sessionCompaction } from "./sessionCompaction";
import { SessionNavigationPanel } from "./SessionNavigationPanel";
import { ScrollToBottomButton } from "./ScrollToBottomButton";
import { SessionTranscriptTransition } from "./SessionTranscriptTransition";
import { useSelectionAutoCopy } from "./useSelectionAutoCopy";
import { useSessionWorkspaceEnvironment } from "./SessionEnvironmentContext";
import {
  isSubagentDelegationCall,
  readSubagentSessionId,
} from "./subagentCallMatch";
import { getSubagentName, getSubagentNameFromId } from "./SubagentIdentity";
import { openWorkspaceSubagent } from "./state/sessionWorkspaceStore";
import type { AgentRunStatus } from "../../adapters/transport/agentRuntime";

const RUN_TERMINAL_STATUSES: readonly AgentRunStatus[] = [
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "blocked",
];

function useSessionTranscriptStatic() {
  return useAgentSessionStore(
    useShallow((s) => {
      const id = s.selectedSessionId;
      return {
        sessionId: id,
        loading: s.detailLoading,
        refreshing: s.detailRefreshing,
        error: s.detailError,
        session: id ? s.sessions.find((ss) => ss.id === id) : undefined,
        runs: s.runs,
        steps: s.steps,
        toolCalls: s.toolCalls,
        messages: s.messages,
        childSessions: id ? s.childSessions[id] : undefined,
        streamingStepId: s.streamingStepId,
        streamingRetry: s.streamingRetry,
        streamingCompletedSteps: s.streamingCompletedSteps,
        navigationReady: !id || !s.sessionDetailCache[id]?.historyWindow?.hasEarlier ||
          Boolean(s.sessionDetailCache[id]?.timelineIndexLoaded || s.sessionDetailCache[id]?.timelineIndexError),
        historyEpoch: id ? s.sessionDetailCache[id]?.historyWindow?.epoch : undefined,
      };
    }),
  );
}



function useStreamingLiveFlags() {
  return useAgentSessionStore(
    useShallow((s) => {
      const live = s.streamingLive;
      return {
        liveHasText: hasStreamingText(live),
        liveHasThinking:
          live.blocks.some(
            (block) =>
              block.type === "thinking" &&
              hasDisplayableReasoning(block.content),
          ) || hasDisplayableReasoning(live.pendingThinking),
        hasLiveToolActivity:
          live.pendingToolCalls.length > 0 ||
          live.blocks.some(
            (block) =>
              block.type === "tool_call" || block.type === "tool_call_group",
          ),
      };
    }),
  );
}

export function SessionTranscript({
  onReadingHistoryChange,
  active = true,
}: {
  active?: boolean;
  onReadingHistoryChange?: (reading: boolean) => void;
}) {
  const { locale } = useLocale();
  const scrollRef = useRef<HTMLDivElement>(null);
  const transcriptContentRef = useRef<HTMLDivElement>(null);
  useSelectionAutoCopy({
    scopeRef: transcriptContentRef,
    message: locale === "zh" ? "已复制到剪贴板" : "Copied to clipboard",
  });

  const {
    session,
    sessionId,
    loading,
    refreshing,
    error,
    runs,
    steps,
    toolCalls,
    messages,
    childSessions,
    streamingStepId,
    streamingRetry,
    streamingCompletedSteps,
    navigationReady,
    historyEpoch,
  } = useSessionTranscriptStatic();
  const {
    liveHasText,
    liveHasThinking,
    hasLiveToolActivity,
  } = useStreamingLiveFlags();
  const { environment } = useSessionWorkspaceEnvironment(sessionId);
  const compactionNotice = useAgentSessionStore(
    (s) => s.contextCompactionNotice,
  );
  const compacting =
    sessionCompaction(session)?.status === "running" ||
    compactionNotice?.status === "running";
  const hasCompactionRow = messages.some(
    (message) =>
      message.metadata?.source === "context_compaction" &&
      (message.metadata.contextCompaction as { status?: string } | undefined)
        ?.status === "running",
  );
  const compactionId = sessionCompaction(session)?.id;
  const pending = usePendingSubmissionStore((state) =>
    sessionId ? state.items[sessionId] : undefined,
  );
  const projected = useMemo(
    () => projectPendingSubmission(pending, runs, messages),
    [pending, runs, messages],
  );
  const responseRunId =
    projected.run?.id ?? (pending ? pending.message.runId : session?.activeRunId);
  const responseRun =
    projected.run ?? runs.find((run) => run.id === responseRunId);
  const persistedAssistantText = useMemo(() => {
    const responseStepIds = new Set(
      steps
        .filter((step) => step.runId === responseRunId)
        .map((step) => step.id),
    );
    const persistedResponse = Boolean(
      responseRunId &&
      messages.some(
        (message) =>
          message.role === "assistant" &&
          Boolean(message.content.trim()) &&
          (message.runId === responseRunId ||
            (message.stepId !== null && responseStepIds.has(message.stepId)) ||
            (pending && message.metadata.requestId === pending.requestId)),
      ),
    );
    return persistedResponse;
  }, [messages, pending?.requestId, responseRunId, steps]);
  const responseCompletedSteps = useMemo(
    () => pending
      ? streamingCompletedSteps.filter(step => responseRunId && step.runId === responseRunId)
      : streamingCompletedSteps,
    [pending, responseRunId, streamingCompletedSteps],
  );
  const completedAssistantText = useMemo(
    () =>
      responseCompletedSteps.some((step) =>
        step.blocks.some(
          (block) => block.type === "text" && Boolean(block.content.trim()),
        ),
      ),
    [responseCompletedSteps],
  );
  const hasAssistantText =
    persistedAssistantText || liveHasText || completedAssistantText;
  const persistedAssistantThinking = useMemo(() => {
    const responseStepIds = new Set(
      steps
        .filter((step) => step.runId === responseRunId)
        .map((step) => step.id),
    );
    const persistedThinking = messages.some((message) => {
      const isThinking =
        message.metadata?.type === "thinking" ||
        message.metadata?.kind === "thought";
      const thought = isThinking ? message.content : message.metadata?.thought;
      return (
        typeof thought === "string" &&
        hasDisplayableReasoning(thought) &&
        ((responseRunId != null && message.runId === responseRunId) ||
          (message.stepId !== null && responseStepIds.has(message.stepId)) ||
          (pending && message.metadata.requestId === pending.requestId))
      );
    });
    return persistedThinking;
  }, [messages, pending?.requestId, responseRunId, steps]);
  const completedAssistantThinking = useMemo(
    () =>
      responseCompletedSteps.some((step) =>
        step.blocks.some(
          (block) =>
            block.type === "thinking" && hasDisplayableReasoning(block.content),
        ),
      ),
    [responseCompletedSteps],
  );
  const hasAssistantThinking =
    persistedAssistantThinking || completedAssistantThinking || liveHasThinking;
  
  
  
  const sessionActive =
    session?.status === "running" ||
    session?.status === "queued" ||
    session?.status === "stopping";
  const finishedRunIsStale =
    sessionActive &&
    Boolean(session?.activeRunId) &&
    responseRun?.id !== session?.activeRunId;
  
  
  const runFinished = Boolean(
    responseRun &&
      RUN_TERMINAL_STATUSES.includes(responseRun.status) &&
      !finishedRunIsStale,
  );
  const detailReady = !loading && !refreshing;
  const retry =
    active &&
    streamingStepId &&
    !runFinished &&
    (session?.status === "running" || session?.status === "queued") &&
    streamingRetry?.phase !== "recovered"
      ? streamingRetry
      : null;
  
  const awaitingReply =
    (Boolean(pending) || !loading) &&
    session?.status !== "waiting_input" &&
    responseRun?.status !== "waiting_input" &&
    !hasAssistantText &&
    !runFinished &&
    (Boolean(pending) ||
      session?.status === "queued" ||
      session?.status === "running");
  const showWaitStatus = awaitingReply && !hasAssistantThinking;
  const waitRow = showWaitStatus ? <ThinkingIndicator quiet={hasLiveToolActivity} /> : undefined;
  const latestRunStatus = useMemo(() => {
    if (!sessionId) return undefined;
    for (let i = runs.length - 1; i >= 0; i -= 1) {
      if (runs[i].sessionId === sessionId) return runs[i].status;
    }
    return undefined;
  }, [runs, sessionId]);
  
  const showLiveBlock = Boolean(streamingStepId) && (!loading || Boolean(pending));
  
  const waitingForHistory = loading && !pending;
  const readingChanged = useCallback((reading: boolean) => {
    if (sessionId) setSessionHistoryReading(sessionId, reading);
    onReadingHistoryChange?.(reading);
  }, [sessionId, onReadingHistoryChange]);
  const { scrollToBottom, isRestoring } = useTranscriptScroll(
    scrollRef,
    sessionId ?? undefined,
    readingChanged,
    active && !waitingForHistory,
  );
  const olderHistory = useOlderTranscriptHistory(
    scrollRef, sessionId, active && detailReady && !waitingForHistory,
  );
  
  const revealed = useTranscriptReveal(
    scrollRef, sessionId,
    !waitingForHistory, active,
  );
  
  const renderPending = useTranscriptRenderPending(scrollRef, sessionId, active);
  const historySettled = !loading && !refreshing;
  const switching = useSwitchTransition(
    sessionId,
    active,
    !renderPending && historySettled && !isRestoring,
  );
  const coldLoading = !revealed && !error;
  const switchingVisible = switching && !coldLoading;
  const preparing = coldLoading || switching;
  
  const delegatedChildIds = useMemo(() => {
    const ids = new Set<string>();
    for (const toolCall of toolCalls) {
      if (!isSubagentDelegationCall(toolCall)) continue;
      const id =
        readSubagentSessionId(toolCall.outputRef) ??
        
        (toolCall.status === "failed" ? null : readSubagentSessionId(toolCall.inputRef));
      if (id) ids.add(id);
    }
    return [...ids];
  }, [toolCalls]);
  
  
  
  const liveDelegationKey = useMemo(
    () =>
      toolCalls
        .filter(isSubagentDelegationCall)
        .filter((call) =>
          [
            "queued",
            "running",
            "stopping",
            "waiting_input",
            "waiting_permission",
          ].includes(call.status),
        )
        .filter(
          (call) =>
            !readSubagentSessionId(call.outputRef) &&
            !readSubagentSessionId(call.inputRef),
        )
        .map((call) => call.id)
        .sort()
        .join(","),
    [toolCalls],
  );
  
  
  const hydratedChildKey = useRef<string | null>(null);
  
  const openChildSession = useCallback(
    (childId: string) => {
      if (!sessionId) return;
      const child = childSessions?.find((item) => item.id === childId);
      openWorkspaceSubagent(
        sessionId,
        childId,
        child ? getSubagentName(child) : getSubagentNameFromId(childId),
      );
    },
    [sessionId, childSessions],
  );
  







  const transcriptSync = useRef<{
    clearedRequestId: string | null;
    timelineKey: string | null;
    pendingKey: string | null;
    step: {
      sessionId: string | null;
      stepId: string | null;
      detailReady: boolean;
    } | null;
    run: {
      sessionId: string | null;
      status: AgentRunStatus | undefined;
      detailReady: boolean;
    } | null;
    compactionKey: string | null;
  }>({
    clearedRequestId: null,
    timelineKey: null,
    pendingKey: null,
    step: null,
    run: null,
    compactionKey: null,
  });

  function syncTranscript(node: HTMLDivElement | null) {
    if (!node) return;
    const sync = transcriptSync.current;

    
    if (
      sessionId &&
      pending &&
      projected.confirmed &&
      (hasAssistantText || runFinished)
    ) {
      if (sync.clearedRequestId !== pending.requestId) {
        sync.clearedRequestId = pending.requestId;
        usePendingSubmissionStore.getState().clear(sessionId, pending.requestId);
      }
    } else if (!pending) {
      sync.clearedRequestId = null;
    }

    
    
    const timelineKey = [
      sessionId ?? "",
      historyEpoch ?? "",
      active,
      detailReady,
      navigationReady,
    ].join("|");
    if (sync.timelineKey !== timelineKey) {
      sync.timelineKey = timelineKey;
      if (active && detailReady && sessionId && !navigationReady)
        void useAgentSessionStore.getState().loadTimelineIndex();
    }

    
    
    if (sessionId) {
      const known = new Set((childSessions ?? []).map((child) => child.id));
      const missing = [
        ...new Set([
          ...(environment?.subagents ?? []).map((child) => child.id),
          
          
          
          ...(session?.childSessionIds ?? []).slice(-32),
          ...delegatedChildIds,
        ]),
      ].filter((id) => !known.has(id));
      
      
      const listing = missing.length === 0 && Boolean(liveDelegationKey);
      if (missing.length || listing) {
        const key = [
          sessionId,
          streamingStepId ?? "history",
          listing ? `list:${liveDelegationKey}` : "ids",
          missing.join(","),
        ].join("|");
        if (hydratedChildKey.current !== key) {
          hydratedChildKey.current = key;
          void useAgentSessionStore
            .getState()
            .fetchChildSessions(sessionId, missing.length ? missing : undefined);
        }
      }
    }

    
    const compactionKey = `${compacting}|${compactionId ?? ""}`;
    if (sync.compactionKey !== compactionKey) {
      sync.compactionKey = compactionKey;
      if (compacting) scrollToBottom(true);
    }

    
    const pendingKey = `${pending?.requestId ?? ""}|${active}`;
    if (sync.pendingKey !== pendingKey) {
      sync.pendingKey = pendingKey;
      if (pending && active) scrollToBottom(true);
    }

    
    const previousStep = sync.step;
    sync.step = { sessionId, stepId: streamingStepId, detailReady };
    if (
      active &&
      ((!preparing && detailReady && previousStep?.detailReady) || pending) &&
      previousStep?.sessionId === sessionId &&
      streamingStepId &&
      !previousStep.stepId
    )
      scrollToBottom(true);

    
    const previousRun = sync.run;
    sync.run = { sessionId, status: latestRunStatus, detailReady };
    if (
      active &&
      ((!preparing && detailReady && previousRun?.detailReady) || pending) &&
      previousRun?.sessionId === sessionId &&
      latestRunStatus &&
      RUN_TERMINAL_STATUSES.includes(latestRunStatus) &&
      previousRun.status &&
      !RUN_TERMINAL_STATUSES.includes(previousRun.status)
    )
      
      scrollToBottom(false);
  }

  return (
    <div className="session-chat flex min-h-0 flex-1 flex-col">
      <div className="session-transcript-viewport relative min-h-0 flex-1">
        <SessionTranscriptTransition
          key={sessionId}
          preparing={coldLoading}
        />
        <div
          ref={scrollRef}
          data-preparing={preparing ? "true" : "false"}
          data-enter={switchingVisible ? "switch" : undefined}
          inert={preparing}
          aria-hidden={preparing}
          tabIndex={0}
          aria-label={locale === "zh" ? "对话记录" : "Conversation history"}
          className="session-chat-scroll scrollbar-none h-full overflow-y-auto"
          aria-busy={preparing || loading || refreshing || olderHistory.loading || olderHistory.settling}
        >
          <div className="session-transcript-body" ref={syncTranscript}>
            {error && projected.messages.length > 0 && (
              <div data-error-toast="off" role="alert" className="px-4 py-2 text-[13px] text-muted-foreground">
                {locale === "zh" ? "历史更新失败，已保留加载的内容。" : "History could not be updated. Loaded content is preserved."}{" "}
                <button type="button" className="underline" onClick={() => void useAgentSessionStore.getState().refreshDetail({ forceFresh: true })}>
                  {locale === "zh" ? "重试" : "Retry"}
                </button>
              </div>
            )}
            {waitingForHistory ? null : error && projected.messages.length === 0 && !showLiveBlock ? (
              <div
                data-error-toast="off"
                role="alert"
                className="p-6 text-center text-[13px] text-muted-foreground"
              >
                <p>
                  {locale === "zh"
                    ? "对话加载失败，请重试"
                    : "Could not load conversation"}
                </p>
                <button
                  type="button"
                  className="mt-3 underline"
                  onClick={() =>
                    void useAgentSessionStore.getState().refreshDetail({ forceFresh: true })
                  }
                >
                  {locale === "zh" ? "重试" : "Retry"}
                </button>
              </div>
            ) : (
              <div
                key={sessionId ?? "empty-session"}
                ref={transcriptContentRef}
                className="session-transcript-content"
              >
                <AgentConversationView
                  session={session}
                  runs={runs}
                  steps={steps}
                  toolCalls={toolCalls}
                  messages={projected.messages}
                  childSessions={childSessions}
                  onExpandChild={openChildSession}
                  excludeStepId={showLiveBlock ? streamingStepId : null}
                  unifiedLive={active && (!loading || Boolean(pending))}
                  submitting={Boolean(pending)}
                  scrollRootRef={scrollRef}
                  liveTurn={
                    retry ? (
                      <RetryIndicator retry={retry} />
                    ) : compacting && !hasCompactionRow ? (
                      <ThinkingIndicator
                        label={
                          locale === "zh"
                            ? "正在压缩上下文"
                            : "Compacting context"
                        }
                      />
                    ) : compactionNotice?.status === "failed" ? (
                      <p data-error-toast="off" role="alert" className="text-[11px] text-danger">
                        {compactionNotice.error}
                      </p>
                    ) : waitRow
                  }
                />
              </div>
            )}
            
            <div
              data-transcript-tail-hold=""
              aria-hidden="true"
              style={{ height: 0 }}
            />
          </div>
        </div>
        {active && !preparing && (
          
          <ScrollToBottomButton
            scrollRef={scrollRef}
            onScrollToBottom={() => scrollToBottom(true)}
          />
        )}
        {active && !preparing && <SessionNavigationPanel scrollRootRef={scrollRef} />}
      </div>
    </div>
  );
}
