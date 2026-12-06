import { lazy, Suspense, useState } from "react";
const HistoricalVisualizationReply = lazy(() => import("./HistoricalVisualizationReply"));
const MergeRequestCard = lazy(() => import("./git-actions/MergeRequestCard"));
const ConversationGitCard = lazy(() => import("./git-merge/ConversationGitCard"));
const InlineVisualization = lazy(() =>
  import("../visualizations/InlineVisualization").then((module) => ({
    default: module.InlineVisualization,
  })),
);
import type { InlineVisualizationReference } from "./visualizationTranscript";
import type { GitMergeReplyPart } from "./gitMergeTranscript";
import { ExpiredMergeTask } from './git-merge/ExpiredMergeTask';
import { useAutoExpandedPreviewIds } from "./PreviewExpansionScope";
import { useTranscriptSession } from "./SessionTranscriptContext";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { MessageActionToolbar } from "./MessageActionToolbar";
import { useShellStore } from "../../shared/state/shellStore";
import { Zap } from "@/shared/ui/icons";
import { hasDisplayableReasoning } from "./activityText";
import { ConversationActivityGroup } from "./ConversationActivityGroup";
import { MediaParts } from "../media/MediaParts";
import type {
  InterleavedTurn,
  TurnContentBlock,
} from "./buildInterleavedTurns";
import { StreamingTextBlock } from "./StreamingTextBlock";
import { PendingSubSessionCard, SubSessionCard } from "./SubSessionCard";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { useLiveStreamContent } from "./LiveStreamContent";
import {
  blocksHaveLivePending,
  hydrateLiveBlocks,
  LIVE_PENDING_PLACEHOLDER,
  type LiveStreamPending,
} from "./streamingLiveBlocks";
import {
  buildTurnRenderSegments,
} from "./toolCallUtils";
import "./conversationFlow.css";

function TranscriptGitMerge({ reference, messageId, superseded }: GitMergeReplyPart) {
  const { sessionId } = useTranscriptSession();
  const historical = useAgentSessionStore((state) =>
    state.sessionDetailCache[reference.sessionId]?.historyWindow?.latest === false,
  );
  
  if (sessionId && sessionId !== reference.sessionId) return null;
  if (superseded) return <ExpiredMergeTask title={reference.title} />;
  return (
    <Suspense fallback={<div className="text-[11px] text-muted-foreground" role="status">正在加载合并任务…</div>}>
      {reference.schema === "synax.git-pr" ? <MergeRequestCard reference={reference} readOnly={historical || !sessionId} /> : <ConversationGitCard reference={reference} messageId={messageId} readOnly={historical || !sessionId} />}
    </Suspense>
  );
}

function TranscriptVisualization({
  reference,
}: {
  reference: InlineVisualizationReference;
}) {
  
  const expanded = useAutoExpandedPreviewIds();
  const defaultCollapsed = Boolean(expanded && !expanded.has(reference.id));
  return (
    <Suspense
      fallback={
        <div className="text-[11px] text-muted-foreground" role="status">
          正在加载预览…
        </div>
      }
    >
      {reference.historyMessage
        ? <HistoricalVisualizationReply
            key={reference.id}
            message={reference.historyMessage}
            previewId={reference.id}
            defaultCollapsed={defaultCollapsed}
          />
        : <InlineVisualization
            visualization={reference}
            defaultCollapsed={defaultCollapsed}
          />}
    </Suspense>
  );
}
function sourceLabel(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function segmentKey(
  segment: (ReturnType<typeof buildTurnRenderSegments>)[number],
  index: number,
): string {
  if (segment.type === "git_merge") return `git-merge:${segment.messageId}`;
  if (segment.type === "visualization") return `visualization:${segment.reference.id}`;
  if (segment.type === "media") return `media:${segment.messageId ?? index}`;
  if (segment.type === "sources")
    return `sources:${segment.sources.map((source) => source.id).join(",") || index}`;
  if (segment.type === "tool_round") {
    const ids = segment.toolBlocks.flatMap((block) =>
      block.type === "tool_call"
        ? [block.call.id]
        : block.type === "tool_call_group"
          ? block.calls.map((call) => call.id)
          : [],
    );
    
    return `tool-round:${ids[0] ?? index}`;
  }
  if (segment.type === "thinking") return `thinking:${index}`;
  if (segment.type === "text") return `text:${index}`;
  if (segment.type === "sub_session") return `sub-session:${segment.session.id}`;
  if (segment.type === "sub_session_pending")
    return `sub-session-pending:${segment.card.callId}`;
  return `context-compacted:${index}`;
}

export function TurnContent({
  blocks,
  onExpandChild,
  rowKeyPrefix = "",
  stepId,
  startedAt,
  isStreaming = false,
  isWorking = isStreaming,
  defaultExpanded,
  holdOpen = false,
}: {
  blocks: readonly TurnContentBlock[];
  onExpandChild?: (sessionId: string) => void;
  rowKeyPrefix?: string;
  stepId?: string;
  
  startedAt?: string;
  isStreaming?: boolean;
  isWorking?: boolean;
  defaultExpanded?: boolean;
  
  holdOpen?: boolean;
}) {
  const [appendReveal] = useState(isStreaming);
  const segments = buildTurnRenderSegments(blocks).filter(
    (segment) => segment.type !== "thinking" || hasDisplayableReasoning(segment.content),
  );
  const render = (segment: (typeof segments)[number], i: number) => {
    const key = segmentKey(segment, i);
    if (segment.type === "git_merge")
      return <TranscriptGitMerge key={key} {...segment} />;
    if (segment.type === "visualization")
      return (
        <TranscriptVisualization
          key={key}
          reference={segment.reference}
        />
      );
    if (segment.type === "media")
      return <MediaParts key={key} parts={segment.parts} />;
    if (segment.type === "text")
      return (
        <StreamingTextBlock
          key={key}
          stepId={stepId}
          text={segment.content}
          isStreaming={isStreaming && segment === segments[segments.length - 1]}
          markdown={segment.markdown}
        />
      );
    if (segment.type === "sources")
      return (
        <div key={key} className="mt-2 flex flex-wrap gap-1.5">
          {segment.sources.map((source, index) => (
            <a
              key={source.id}
              href={source.url}
              target="_blank"
              rel="noreferrer"
              className="max-w-full truncate rounded-md border border-default-200 px-2 py-1 text-[10px] text-primary hover:bg-default-100"
              title={source.title || source.url}
            >
              {index + 1}. {source.title || sourceLabel(source.url)}
            </a>
          ))}
        </div>
      );
    if (segment.type === "sub_session")
      return (
        <SubSessionCard
          key={key}
          session={segment.session}
          onExpand={onExpandChild}
        />
      );
    if (segment.type === "sub_session_pending")
      return <PendingSubSessionCard key={key} card={segment.card} />;
    if (segment.type === "context_compacted")
      return (
        <div
          key={key}
          className="flex items-center gap-2 rounded-md border border-warning/20 bg-warning/5 px-3 py-1.5 text-[10px] text-warning"
        >
          <Zap size={12} />
          <span>
            上下文压缩: {segment.originalTokens.toLocaleString()} →{" "}
            {segment.compressedTokens.toLocaleString()} tokens (
            {segment.messageCount} 条消息被摘要)
          </span>
        </div>
      );
    return null;
  };
  
  const content = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const key = segmentKey(segment, index);
    if (segment.type === "thinking" || segment.type === "tool_round") {
      const activityBlocks: TurnContentBlock[] = [];
      while (index < segments.length) {
        const activity = segments[index];
        if (activity.type === "thinking") activityBlocks.push(activity);
        else if (activity.type === "tool_round") activityBlocks.push(...activity.toolBlocks);
        else break;
        index += 1;
      }
      const working = isWorking && index === segments.length;
      content.push(
        <ConversationActivityGroup
          key={key}
          blocks={activityBlocks}
          rememberKey={rowKeyPrefix ? `${rowKeyPrefix}:${key}` : undefined}
          startedAt={startedAt}
          working={working}
          streaming={isStreaming && working}
          defaultExpanded={defaultExpanded}
          holdOpen={holdOpen && index === segments.length}
        />,
      );
      index -= 1;
      continue;
    }
    content.push(
      <div key={key} className="session-flow-entry session-answer-region">
        {render(segment, index)}
      </div>,
    );
  }
  return (
    <div className={appendReveal ? "session-conversation-flow session-flow-append" : "session-conversation-flow"}>
      <div className="session-flow-content">{content}</div>
    </div>
  );
}

function TurnBodyView({
  turn,
  entryId,
  onExpandChild,
  isStreaming = false,
  isWorking = isStreaming,
  showsHiddenReasoning = false,
  showActions = true,
  
  reserveActions = false,
  pending = null,
}: {
  turn: InterleavedTurn;
  entryId: string;
  onExpandChild?: (sessionId: string) => void;
  isStreaming?: boolean;
  isWorking?: boolean;
  



  showsHiddenReasoning?: boolean;
  pending?: LiveStreamPending | null;
  




  showActions?: boolean;
  reserveActions?: boolean;
}) {
  const showThinking = useShellStore((state) => state.preferences.sessionShowThinking);
  const blocks = hydrateLiveBlocks(turn.blocks, pending);
  const visibleBlocks = (showThinking
    ? blocks
    : blocks.filter((block) => block.type !== "thinking")
  ).filter(
    (block) => !(block.type === "thinking" && block.content === LIVE_PENDING_PLACEHOLDER),
  );
  
  
  const hasActivityChip = visibleBlocks.some(
    (block) => block.type === "tool_call" || block.type === "tool_call_group",
  );
  const textBlocks = blocks.filter((block) => block.type === "text");
  
  const stoppedEarly =
    turn.status === "cancelled" ||
    turn.status === "interrupted" ||
    turn.status === "failed" ||
    turn.status === "blocked";
  const text = textBlocks.map((block) => block.content).join("\n\n");
  const hasAnswer = Boolean(
    text ||
    turn.blocks.some(
      (block) => block.type === "media" || block.type === "visualization" || block.type === "git_merge",
    ),
  );
  return (
    <div data-stream-step-id={turn.stepId} className="session-turn-content message-action-group flex min-w-0 flex-1 flex-col gap-1">
      {visibleBlocks.length > 0 && <TurnContent blocks={visibleBlocks} onExpandChild={onExpandChild} rowKeyPrefix={entryId} stepId={turn.stepId ?? undefined} startedAt={turn.startedAt} isStreaming={isStreaming} isWorking={isWorking} holdOpen={stoppedEarly} />}
      {showsHiddenReasoning && !hasActivityChip && <ThinkingIndicator />}
      {hasAnswer && !showActions && reserveActions && (
        
        <div className="message-action-toolbar" aria-hidden="true" />
      )}
      {hasAnswer && showActions && (
        <MessageActionToolbar
          role="assistant"
          text={text}
          timestamp={isStreaming ? null : turn.completedAt}
        />
      )}
    </div>
  );
}

export function TurnBody(props: Parameters<typeof TurnBodyView>[0]) {
  
  const streaming = props.isStreaming || blocksHaveLivePending(props.turn.blocks);
  
  
  
  
  const pending = useLiveStreamContent();
  return <TurnBodyView {...props} pending={streaming ? pending : null} />;
}
