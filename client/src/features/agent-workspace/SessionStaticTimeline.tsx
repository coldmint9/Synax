import { TimelineVirtualWindow } from "./TimelineVirtualWindow";
import { memo, useCallback, useMemo, type ReactNode, type RefObject } from "react";
import { shallow } from "zustand/shallow";
import { Skeleton } from "@/shared/ui/ui/Display";
import { useLocale } from "../../shared/hooks/useLocale";
import type {
  AgentRun,
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
  ToolCallRecord,
} from "../../adapters/transport/agentRuntime";
import {
  autoExpandedPreviewIds,
  buildConversationTimeline,
  pinnedPreviewEntryIds,
  type ConversationTimelineEntry,
} from "./buildConversationTimeline";
import { PreviewExpansionProvider } from "./PreviewExpansionScope";
import { TimelineEntryView } from "./TimelineEntryView";
import { TimelineLazyEntry } from "./TimelineLazyEntry";
import { groupActivityEntries } from "./groupActivityEntries";
import {
  EMPTY_LIVE_STRUCTURE,
  isReasoningStreaming,
  LIVE_PENDING_PLACEHOLDER,
  materializeLiveStructure,
  toolCallsToBlocks,
} from "./streamingLiveBlocks";
import { LiveStreamContentProvider } from "./LiveStreamContent";
import type { TurnContentBlock } from "./buildInterleavedTurns";
import { withSubagentCards } from "./subagentCallMatch";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { isLiveStepPersisted } from "./state/liveStepRetirement";
import { useShellStore } from "../../shared/state/shellStore";
import { useAppendedEntryIds } from "./useAppendedEntryIds";
import "./transcriptAppend.css";
import type { ConversationController } from "./state/conversationController";
import { useScopedConversationValue } from "./state/useConversationState";
import { closeoutTailSteps, projectCloseoutBlocks } from "./closeout/closeoutTranscript";

interface Props {
  liveTurn?: ReactNode;
  unifiedLive?: boolean;
  session?: AgentSession;
  runs: AgentRun[];
  steps: AgentRunStep[];
  messages: AgentRuntimeMessage[];
  toolCalls: ToolCallRecord[];
  childSessions?: AgentSession[];
  excludeStepId?: string | null;
  isRunning?: boolean;
  onExpandChild?: (sessionId: string) => void;
  scrollRootRef?: RefObject<HTMLElement | null>;
  scopedConversation?: ConversationController;
}

type RowsProps = Pick<Props, "liveTurn" | "onExpandChild" | "scrollRootRef" | "scopedConversation"> & {
  entries: ConversationTimelineEntry[];
  sessionId?: string;
  
  childSessions?: AgentSession[];
  streaming?: boolean;
  liveId?: string | null;
  liveSeed?: readonly TurnContentBlock[];
  liveAfterCloseout?: boolean;
  
  liveStartedAt?: string | null;
  
  runByStep?: ReadonlyMap<string, string>;
  



  hiddenReasoning?: boolean;
};

type RowProps = {
  entry: ConversationTimelineEntry;
  sessionId?: string;
  onExpandChild?: (sessionId: string) => void;
  isWorking: boolean;
  isStreaming: boolean;
  showsHiddenReasoning: boolean;
  appended: boolean;
  
  reserveActions?: boolean;
};

const EMPTY_LIVE_SEED: readonly TurnContentBlock[] = [];






function dedupeSubagentCards(
  entries: ConversationTimelineEntry[],
): ConversationTimelineEntry[] {
  const seenChildIds = new Set<string>();
  const seenPendingCallIds = new Set<string>();
  
  
  const realChildIds = new Set<string>();
  const realChildrenByName = new Map<string, AgentSession[]>();
  const collectRealCards = (blocks: readonly TurnContentBlock[]) => {
    for (const block of blocks) {
      if (block.type !== "sub_session") continue;
      realChildIds.add(block.session.id);
      const name = block.session.sessionMetadata?.subagentName?.trim();
      if (!name) continue;
      const bucket = realChildrenByName.get(name);
      if (bucket) bucket.push(block.session);
      else realChildrenByName.set(name, [block.session]);
    }
  };
  for (const entry of entries) {
    if (entry.kind === "agent") collectRealCards(entry.turn.blocks);
    else if (entry.kind === "work_log")
      for (const turn of entry.turns) collectRealCards(turn.blocks);
    else if (entry.kind === "delegations") collectRealCards(entry.blocks);
  }

  const filterBlocks = (
    blocks: readonly TurnContentBlock[],
  ): readonly TurnContentBlock[] => {
    let changed = false;
    const filtered = blocks.filter((block) => {
      if (block.type === "sub_session") {
        if (seenChildIds.has(block.session.id)) {
          changed = true;
          return false;
        }
        seenChildIds.add(block.session.id);
      } else if (block.type === "sub_session_pending") {
        const startedAt = block.card.startedAt
          ? Date.parse(block.card.startedAt)
          : Number.NaN;
        
        
        const sameAttempt = Boolean(
          block.card.name &&
            Number.isFinite(startedAt) &&
            realChildrenByName.get(block.card.name)?.some((child) => {
              const createdAt = Date.parse(child.createdAt);
              return (
                Number.isFinite(createdAt) &&
                Math.abs(createdAt - startedAt) < 120_000
              );
            }),
        );
        if (
          (block.card.childSessionId &&
            realChildIds.has(block.card.childSessionId)) ||
          sameAttempt ||
          seenPendingCallIds.has(block.card.callId)
        ) {
          changed = true;
          return false;
        }
        seenPendingCallIds.add(block.card.callId);
      }
      return true;
    });
    return changed ? filtered : blocks;
  };

  return entries.map((entry) => {
    if (entry.kind === "agent") {
      const blocks = filterBlocks(entry.turn.blocks);
      return blocks === entry.turn.blocks
        ? entry
        : { ...entry, turn: { ...entry.turn, blocks } };
    }
    if (entry.kind === "work_log") {
      let changed = false;
      const turns = entry.turns.map((turn) => {
        const blocks = filterBlocks(turn.blocks);
        if (blocks === turn.blocks) return turn;
        changed = true;
        return { ...turn, blocks };
      });
      return changed ? { ...entry, turns } : entry;
    }
    if (entry.kind === "delegations") {
      const blocks = filterBlocks(entry.blocks);
      return blocks === entry.blocks ? entry : { ...entry, blocks };
    }
    return entry;
  });
}

function sameTurn(
  a: Extract<ConversationTimelineEntry, { kind: "agent" }>["turn"],
  b: Extract<ConversationTimelineEntry, { kind: "agent" }>["turn"],
): boolean {
  return (
    a.stepId === b.stepId &&
    a.index === b.index &&
    a.status === b.status &&
    a.completedAt === b.completedAt &&
    a.blocks.length === b.blocks.length &&
    a.blocks.every((block, index) => shallow(block, b.blocks[index]))
  );
}

function sameTimelineEntry(
  previous: ConversationTimelineEntry,
  next: ConversationTimelineEntry,
): boolean {
  if (previous === next) return true;
  if (
    previous.kind !== next.kind ||
    previous.id !== next.id ||
    previous.createdAt !== next.createdAt ||
    previous.label !== next.label
  )
    return false;
  switch (previous.kind) {
    case "agent":
      return (
        next.kind === "agent" &&
        
        
        
        
        (previous.finalReply === true) === (next.finalReply === true) &&
        sameTurn(previous.turn, next.turn)
      );
    case "user":
      return (
        next.kind === "user" &&
        previous.content === next.content &&
        previous.contentParts === next.contentParts
      );
    case "work_log":
      return (
        next.kind === "work_log" &&
        previous.stats.stepCount === next.stats.stepCount &&
        previous.stats.toolCallCount === next.stats.toolCallCount &&
        previous.stats.thinkingChars === next.stats.thinkingChars &&
        previous.stats.elapsedMs === next.stats.elapsedMs &&
        previous.turns.length === next.turns.length &&
        previous.turns.every((turn, index) => sameTurn(turn, next.turns[index]))
      );
    case "delegations":
      return (
        next.kind === "delegations" &&
        previous.blocks.length === next.blocks.length &&
        previous.blocks.every((block, index) =>
          shallow(block, next.blocks[index]),
        )
      );
    case "interaction":
      return next.kind === "interaction" && previous.interaction === next.interaction;
    case "compaction":
      return next.kind === "compaction" && previous.state === next.state;
    case "closeout":
      return next.kind === "closeout" && previous.session === next.session &&
        shallow(previous.closeout, next.closeout);
    case "error":
      return next.kind === "error" && previous.message === next.message && previous.model === next.model;
    case "model_switch":
      return next.kind === "model_switch" && previous.fromModel === next.fromModel && previous.toModel === next.toModel;
  }
}

const TimelineRow = memo(
  function TimelineRow({
    entry,
    onExpandChild,
    isWorking,
    isStreaming,
    showsHiddenReasoning,
    appended,
    reserveActions = false,
  }: RowProps) {
    return (
      <TimelineLazyEntry entryId={entry.id} appended={appended}>
        <TimelineEntryView
          entry={entry}
          onExpandChild={onExpandChild}
          isWorking={isWorking}
          isStreaming={isStreaming}
          showsHiddenReasoning={showsHiddenReasoning}
          reserveActions={reserveActions}
        />
      </TimelineLazyEntry>
    );
  },
  (previous, next) => {
    if (
      previous.sessionId !== next.sessionId ||
      previous.onExpandChild !== next.onExpandChild ||
      previous.isWorking !== next.isWorking ||
      previous.isStreaming !== next.isStreaming ||
      previous.showsHiddenReasoning !== next.showsHiddenReasoning ||
      previous.reserveActions !== next.reserveActions
    )
      return false;
    return sameTimelineEntry(previous.entry, next.entry);
  },
);


function timelineRowIndexes(
  entries: ConversationTimelineEntry[],
  liveId: string | null | undefined,
  hiddenReasoning: boolean | undefined,
) {
  let latestActivityIndex = -1;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry.kind === "user") break;
    if (entry.kind !== "agent") continue;
    
    const hasReply = entry.turn.blocks.some((block) =>
      (block.type === "text" && Boolean(block.content.trim())) || block.type === "media" ||
      block.type === "visualization" || block.type === "git_merge" ||
      block.type === "sub_session",
    );
    if (hasReply) break;
    if (entry.turn.blocks.some((block) =>
      block.type === "thinking" || block.type === "tool_call" || block.type === "tool_call_group",
    )) {
      latestActivityIndex = index;
      break;
    }
  }
  if (liveId) {
    let liveIndex = -1;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry.kind === "agent" && entry.turn.stepId === liveId) {
        const hasReply = entry.turn.blocks.some((block) =>
          (block.type === "text" && Boolean(block.content.trim())) || block.type === "media" ||
          block.type === "visualization" || block.type === "git_merge" ||
          block.type === "sub_session",
        );
        if (hasReply) break;
        if (entry.turn.blocks.some((block) =>
          block.type === "thinking" || block.type === "tool_call" || block.type === "tool_call_group",
        )) {
          liveIndex = index;
          break;
        }
      }
    }
    if (liveIndex >= 0) latestActivityIndex = liveIndex;
  }
  
  let liveStepIndex = -1;
  if (hiddenReasoning && liveId) {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry.kind === "agent" && entry.turn.stepId === liveId) {
        liveStepIndex = index;
        break;
      }
    }
  }
  
  
  
  
  
  let liveStepLastIndex = -1;
  if (liveId) {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry.kind === "agent" && entry.turn.stepId === liveId) {
        liveStepLastIndex = index;
        break;
      }
    }
  }
  return { latestActivityIndex, liveStepIndex, liveStepLastIndex };
}

type RowContext = RowsProps & {
  appendedIds: ReadonlySet<string>;
  indexes: ReturnType<typeof timelineRowIndexes>;
};


function renderTimelineRow(
  entry: ConversationTimelineEntry,
  index: number,
  context: RowContext,
) {
  const {
    entries,
    sessionId,
    streaming,
    liveId,
    onExpandChild,
    appendedIds,
    hiddenReasoning,
    indexes,
  } = context;
  const { latestActivityIndex, liveStepIndex, liveStepLastIndex } = indexes;
  return (
    <TimelineRow
      key={`${sessionId ?? "standalone"}:${entry.kind}-${entry.id}`}
      entry={entry}
      sessionId={sessionId}
      onExpandChild={onExpandChild}
      appended={appendedIds.has(entry.id)}
      reserveActions={
        Boolean(liveId) &&
        entry.kind === "agent" &&
        entry.turn.stepId === liveId &&
        index === liveStepLastIndex
      }
      showsHiddenReasoning={Boolean(index === liveStepIndex && hiddenReasoning)}
      isWorking={Boolean(streaming && index === latestActivityIndex)}
      isStreaming={Boolean(
        streaming &&
          entry.kind === "agent" &&
          entry.turn.status === "running" &&
          (liveId ? entry.turn.stepId === liveId : index === entries.length - 1),
      )}
    />
  );
}


function renderTimelineRows(
  context: RowContext,
  visibleEntries: ConversationTimelineEntry[],
  start: number,
) {
  return visibleEntries.map((entry, visibleIndex) =>
    renderTimelineRow(entry, start + visibleIndex, context),
  );
}

function TimelineRows({
  entries,
  liveId,
  sessionId,
  childSessions,
  streaming,
  onExpandChild,
  scrollRootRef,
  liveSeed = EMPTY_LIVE_SEED,
  liveTurn,
  liveAfterCloseout = false,
  liveStartedAt = null,
  runByStep,
  scopedConversation,
}: RowsProps) {
  const subscribeGlobal = Boolean(!scopedConversation && liveId);
  const globalBlocks = useAgentSessionStore((s) =>
    subscribeGlobal ? s.streamingLive.blocks : EMPTY_LIVE_STRUCTURE.blocks,
  );
  const globalPendingToolCalls = useAgentSessionStore((s) =>
    subscribeGlobal ? s.streamingLive.pendingToolCalls : EMPTY_LIVE_STRUCTURE.pendingToolCalls,
  );
  const globalHasThinking = useAgentSessionStore((s) =>
    subscribeGlobal ? isReasoningStreaming(s.streamingLive) : false,
  );
  const globalHasText = useAgentSessionStore((s) =>
    subscribeGlobal ? Boolean(s.streamingLive.pendingText.trim()) : false,
  );
  const scopedBlocks = useScopedConversationValue(
    scopedConversation,
    (s) => s.streamingLive.blocks,
  );
  const scopedPendingToolCalls = useScopedConversationValue(
    scopedConversation,
    (s) => s.streamingLive.pendingToolCalls,
  );
  const scopedHasThinking = useScopedConversationValue(
    scopedConversation,
    (s) => isReasoningStreaming(s.streamingLive),
  );
  const scopedHasText = useScopedConversationValue(
    scopedConversation,
    (s) => Boolean(s.streamingLive.pendingText.trim()),
  );
  const structure = useMemo(
    () =>
      scopedConversation
        ? {
            blocks: scopedBlocks ?? EMPTY_LIVE_STRUCTURE.blocks,
            pendingToolCalls: scopedPendingToolCalls ?? EMPTY_LIVE_STRUCTURE.pendingToolCalls,
            hasThinking: scopedHasThinking ?? false,
            hasText: scopedHasText ?? false,
          }
        : {
            blocks: globalBlocks,
            pendingToolCalls: globalPendingToolCalls,
            hasThinking: globalHasThinking,
            hasText: globalHasText,
          },
    [
      scopedConversation,
      scopedBlocks,
      scopedPendingToolCalls,
      scopedHasThinking,
      scopedHasText,
      globalBlocks,
      globalPendingToolCalls,
      globalHasThinking,
      globalHasText,
    ],
  );
  const showThinking = useShellStore((s) => s.preferences.sessionShowThinking);
  const pendingToolBlocks = useMemo(
    () => toolCallsToBlocks(structure.pendingToolCalls),
    [structure.pendingToolCalls],
  );
  const liveBlocks = useMemo(
    () => liveId ? projectCloseoutBlocks(
      [...liveSeed, ...materializeLiveStructure(structure, pendingToolBlocks)],
      liveAfterCloseout,
    ) : EMPTY_LIVE_SEED,
    [liveId, liveSeed, structure, pendingToolBlocks, liveAfterCloseout],
  );
  
  const hiddenReasoning = streaming && !showThinking && liveBlocks.some(
    (block) => block.type === "thinking" && block.content === LIVE_PENDING_PLACEHOLDER,
  );
  const combined = useMemo(() => {
    if (!liveId) return groupActivityEntries(dedupeSubagentCards(entries), runByStep);
    const rows = [...entries];
    const interactionIndex = rows.findIndex(
      (entry) =>
        entry.kind === "interaction" && entry.interaction.stepId === liveId,
    );
    
    const answer = withSubagentCards(
      liveBlocks,
      { parentSessionId: sessionId, childSessions, startedAt: liveStartedAt },
    );
    const insertion = interactionIndex < 0 ? rows.length : interactionIndex;
    rows.splice(insertion, 0, {
      id: liveId,
      kind: "agent",
      createdAt: "",
      label: "",
      turn: {
        stepId: liveId,
        startedAt: liveStartedAt ?? "",
        index: 0,
        status: "running",
        duration: null,
        completedAt: null,
        blocks: answer,
      },
    });
    return groupActivityEntries(dedupeSubagentCards(rows), runByStep);
  }, [
    entries,
    liveId,
    liveBlocks,
    sessionId,
    childSessions,
    liveStartedAt,
    runByStep,
  ]);
  const appendedIds = useAppendedEntryIds(combined, sessionId);
  
  const previewEntryIds = useMemo(() => pinnedPreviewEntryIds(combined), [combined]);
  
  const expandedPreviewIds = useMemo(() => autoExpandedPreviewIds(combined), [combined]);
  
  const rowIndexes = useMemo(
    () => timelineRowIndexes(combined, liveId, hiddenReasoning),
    [combined, liveId, hiddenReasoning],
  );
  const rowContext = useMemo<RowContext>(
    () => ({
      entries: combined,
      sessionId,
      streaming,
      liveId,
      onExpandChild,
      scrollRootRef,
      appendedIds,
      hiddenReasoning,
      indexes: rowIndexes,
    }),
    [
      combined,
      sessionId,
      streaming,
      liveId,
      onExpandChild,
      scrollRootRef,
      appendedIds,
      hiddenReasoning,
      rowIndexes,
    ],
  );
  const renderRow = useCallback(
    (entry: ConversationTimelineEntry, index: number) =>
      renderTimelineRow(entry, index, rowContext),
    [rowContext],
  );
  const renderRows = useCallback(
    (visibleEntries: ConversationTimelineEntry[], start: number) =>
      renderTimelineRows(rowContext, visibleEntries, start),
    [rowContext],
  );
  return (
    <LiveStreamContentProvider liveId={liveId} scopedConversation={scopedConversation}>
      <PreviewExpansionProvider expanded={expandedPreviewIds}>
        <TimelineVirtualWindow
          key={sessionId ?? "standalone"}
          tail={liveTurn}
          entries={combined}
          scrollRootRef={scrollRootRef}
          pinnedEntryIds={previewEntryIds}
          renderRows={renderRows}
          renderRow={renderRow}
        />
      </PreviewExpansionProvider>
    </LiveStreamContentProvider>
  );
}

export const SessionStaticTimeline = memo(function SessionStaticTimeline({
  unifiedLive = false,
  liveTurn,
  session,
  runs,
  steps,
  messages,
  toolCalls,
  childSessions,
  excludeStepId = null,
  isRunning = false,
  onExpandChild,
  scrollRootRef,
  scopedConversation,
}: Props) {
  const { t } = useLocale();
  const globalHistoryWindow = useAgentSessionStore(s => !scopedConversation && session ? s.sessionDetailCache[session.id]?.historyWindow : undefined);
  const scopedHistoryWindow = useScopedConversationValue(scopedConversation, s => s.history.historyWindow);
  const historyWindow = scopedConversation ? scopedHistoryWindow : globalHistoryWindow;
  const includeInitialPrompt = !historyWindow?.hasEarlier;
  const browsingHistory = historyWindow?.latest === false;
  const stepRunById = useMemo(
    () => new Map(steps.map((step) => [step.id, step.runId])),
    [steps],
  );
  const closeoutTailStepIds = useMemo(
    () => closeoutTailSteps(session, steps, toolCalls),
    [session, steps, toolCalls],
  );

  const globalInteractions = useAgentSessionStore((s) =>
    !scopedConversation && s.interactionState?.sessionId === session?.id
      ? s.interactionState?.items
      : undefined,
  );
  const scopedInteractions = useScopedConversationValue(scopedConversation, s => s.interactions);
  const interactions = scopedConversation ? scopedInteractions : globalInteractions;
  const foldWorkRuns = useShellStore((s) => s.preferences.sessionFoldWorkRuns);
  const globalParkedSnapshots = useAgentSessionStore((s) =>
    !scopedConversation && unifiedLive && !browsingHistory ? s.streamingCompletedSteps : null,
  );
  const globalLiveId = useAgentSessionStore((s) =>
    !scopedConversation && unifiedLive && !browsingHistory ? s.streamingStepId : null,
  );
  const scopedParkedSnapshots = useScopedConversationValue(scopedConversation, s => s.streamingCompletedSteps);
  const scopedLiveId = useScopedConversationValue(scopedConversation, s => s.streamingStepId);
  const parkedSnapshots = scopedConversation ? scopedParkedSnapshots : globalParkedSnapshots;
  const liveId = scopedConversation ? scopedLiveId : globalLiveId;
  
  const snapshots = useMemo(
    () => parkedSnapshots?.filter(snapshot =>
      snapshot.stepId === liveId || !isLiveStepPersisted(snapshot, steps, messages, toolCalls),
    ) ?? null,
    [parkedSnapshots, liveId, steps, messages, toolCalls],
  );
  const showLive = Boolean(liveId && excludeStepId === liveId);
  const excludedStepIds = useMemo(
    () => (snapshots ?? []).map((snapshot) => snapshot.stepId),
    [snapshots],
  );
  const excludedRunIds = useMemo(() => {
    const runIds = new Set(
      (snapshots ?? [])
        .map((snapshot) => snapshot.runId)
        .filter((runId): runId is string => Boolean(runId)),
    );
    if (showLive && liveId) {
      const liveStep = steps.find((step) => step.id === liveId);
      if (liveStep?.runId) runIds.add(liveStep.runId);
    }
    return [...runIds];
  }, [snapshots, showLive, liveId, steps]);
  const timeline = useMemo(() => {
    
    const pendingSnapshots = (snapshots ?? []).filter(
      (snapshot) => snapshot.stepId !== liveId,
    );
    const snapshotIds = new Set(
      pendingSnapshots.map((snapshot) => snapshot.stepId),
    );
    const entries = buildConversationTimeline(
      runs,
      steps.filter((step) => !snapshotIds.has(step.id)),
      messages,
      toolCalls,
      childSessions,
      {
        excludeStepId,
        excludeStepIds: excludedStepIds,
        excludeRunIds: excludedRunIds,
        closeoutTailStepIds,
        session,
        foldWorkRuns,
        includeInitialPrompt,
        interactions: browsingHistory ? undefined : interactions,
      },
    );
    for (const snapshot of pendingSnapshots) {
      const blocks = projectCloseoutBlocks(snapshot.blocks, closeoutTailStepIds.has(snapshot.stepId));
      if (!blocks.length) continue;
      const step = steps.find(step => step.id === snapshot.stepId);
      const run = runs.find(run => run.id === (snapshot.runId ?? step?.runId));
      const createdAt = step?.startedAt ?? snapshot.startedAt ?? run?.startedAt ?? "";
      const interactionIndex = entries.findIndex(
        (entry) =>
          entry.kind === "interaction" &&
          entry.interaction.stepId === snapshot.stepId,
      );
      const laterIndex = entries.findIndex(entry =>
        Date.parse(entry.createdAt) > Date.parse(createdAt),
      );
      entries.splice(
        interactionIndex >= 0 ? interactionIndex : laterIndex >= 0 ? laterIndex : entries.length,
        0,
        {
          id: snapshot.stepId,
          kind: "agent",
          createdAt,
          label: "",
          turn: {
            stepId: snapshot.stepId,
            startedAt: createdAt,
            index: snapshot.stepIndex,
            status: "completed",
            duration: null,
            completedAt: null,
            
            blocks: withSubagentCards(blocks, {
              parentSessionId: session?.id,
              childSessions,
              startedAt: createdAt,
            }),
          },
        },
      );
    }
    return entries.filter(
      (entry) =>
        entry.kind !== "interaction" ||
        entry.interaction.status !== "pending",
    );
  }, [
    runs,
    steps,
    messages,
    toolCalls,
    childSessions,
    excludeStepId,
    session,
    foldWorkRuns,
    includeInitialPrompt,
    browsingHistory,
    snapshots,
    liveId,
    excludedStepIds,
    excludedRunIds,
    closeoutTailStepIds,
    interactions,
  ]);

  if (timeline.length === 0 && !showLive)
    return (
      <>
        <div className="flex flex-col items-center justify-center gap-3 py-8">
          {isRunning ? (
            <>
              <Skeleton className="h-4 w-3/4 rounded-lg" />
              <Skeleton className="h-4 w-1/2 rounded-lg" />
              <Skeleton className="h-4 w-2/3 rounded-lg" />
            </>
          ) : (
            <span className="text-sm text-muted-foreground/50">
              {t("sessionNoRecords")}
            </span>
          )}
        </div>
        {liveTurn}
      </>
    );
  return (
    <div className="flex flex-col gap-5">
      <TimelineRows
        liveTurn={liveTurn}
        scopedConversation={scopedConversation}
        entries={timeline}
        liveId={showLive ? liveId : null}
        liveAfterCloseout={Boolean(liveId && closeoutTailStepIds.has(liveId))}
        streaming={isRunning}
        sessionId={session?.id}
        childSessions={childSessions}
        liveStartedAt={
          showLive && liveId
            ? steps.find((step) => step.id === liveId)?.startedAt ?? null
            : null
        }
        onExpandChild={onExpandChild}
        scrollRootRef={scrollRootRef}
        runByStep={stepRunById}
        liveSeed={
          showLive
            ? snapshots?.find((snapshot) => snapshot.stepId === liveId)?.blocks
            : undefined
        }
      />
    </div>
  );
});
