import type { LlmRetryState } from "../../adapters/transport/sessionLive";
import { RetryIndicator } from "./RetryIndicator";
import { memo, useCallback, useMemo, useRef } from "react";
import type { AgentRunStep } from "../../adapters/transport/agentRuntime";
import { ThinkingIndicator } from "./ThinkingIndicator";
import type { TurnContentBlock } from "./buildInterleavedTurns";
import { TurnContent } from "./TurnBody";
import {
  materializeLiveBlocks,
  type StreamingLiveBuffers,
} from "./streamingLiveBlocks";
import { useShellStore } from "../../shared/state/shellStore";
import { listen } from "../../shared/core/dom";


type FollowRef = (node: HTMLDivElement | null) => (() => void) | undefined;

const CompletedStepView = memo(function CompletedStepView({
  blocks,
  stepId,
  followRef,
}: {
  blocks: readonly TurnContentBlock[];
  stepId: string;
  followRef?: FollowRef;
}) {
  const showThinking = useShellStore((state) => state.preferences.sessionShowThinking);
  const visibleBlocks = showThinking ? blocks : blocks.filter((block) => block.type !== "thinking");
  if (visibleBlocks.length === 0) return null;
  
  return (
    <div ref={followRef} className="session-completed-step">
      <div className="session-turn-content flex min-w-0 flex-1 flex-col gap-1">
        <TurnContent blocks={visibleBlocks} rowKeyPrefix={stepId} stepId={stepId} />
      </div>
    </div>
  );
});

const LiveStepView = memo(function LiveStepView({
  streamingLive,
  retry,
  stepId,
  followRef,
}: {
  retry?: LlmRetryState | null;
  streamingLive: StreamingLiveBuffers;
  stepId: string;
  followRef?: FollowRef;
}) {
  const showThinking = useShellStore((state) => state.preferences.sessionShowThinking);
  const blocks = useMemo(
    () => {
      const content = materializeLiveBlocks(streamingLive);
      return showThinking ? content : content.filter((block) => block.type !== "thinking");
    },
    [streamingLive, showThinking],
  );
  const hasContent = blocks.length > 0;

  return (
    <div ref={followRef} data-stream-step-id={stepId} className="session-turn-content flex min-w-0 flex-1 flex-col gap-1">
      {hasContent ? (
        <TurnContent blocks={blocks} isStreaming rowKeyPrefix={stepId} stepId={stepId} />
      ) : !retry ? (
        <ThinkingIndicator />
      ) : null}
      {retry && <RetryIndicator retry={retry} />}
    </div>
  );
});

interface Props {
  steps: AgentRunStep[];
  retry?: LlmRetryState | null;
  streamingStepId: string | null;
  streamingLive: StreamingLiveBuffers;
  streamingCompletedSteps: Array<{
    stepId: string;
    stepIndex: number;
    blocks: readonly TurnContentBlock[];
  }>;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
}

export const SessionLiveTurn = memo(function SessionLiveTurn({
  steps,
  streamingStepId,
  retry,
  streamingLive,
  streamingCompletedSteps,
  scrollContainerRef,
}: Props) {
  const isNearBottom = useRef(true);

  const streamingStep = streamingStepId
    ? steps.find((step) => step.id === streamingStepId)
    : undefined;
  const showLiveBlock =
    Boolean(streamingStepId) &&
    (!streamingStep || streamingStep.status === "running");

  const pendingCompletedSteps = streamingCompletedSteps;
  const completedCount = pendingCompletedSteps.length;

  





  const followRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return undefined;
    const element = scrollContainerRef?.current;
    if (!element) return undefined;
    const onScroll = () => {
      isNearBottom.current =
        element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    };
    const stopScroll = listen(element, "scroll", onScroll, { passive: true });
    if (isNearBottom.current) {
      
      element.scrollTop = element.scrollHeight;
    }
    return stopScroll;
  }, [scrollContainerRef, streamingLive, completedCount]);

  if (!showLiveBlock && pendingCompletedSteps.length === 0) {
    return null;
  }

  return (
    <>
      {pendingCompletedSteps.map((step, index) => (
        <CompletedStepView
          key={step.stepId}
          blocks={step.blocks}
          stepId={step.stepId}
          followRef={
            showLiveBlock || index < completedCount - 1 ? undefined : followRef
          }
        />
      ))}
      {showLiveBlock ? (
        <LiveStepView
          key={streamingStepId}
          stepId={streamingStepId!}
          streamingLive={streamingLive}
          retry={retry}
          followRef={followRef}
        />
      ) : null}
    </>
  );
});
