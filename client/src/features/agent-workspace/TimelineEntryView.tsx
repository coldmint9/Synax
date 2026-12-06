import { ContextCompactionFeedback } from "./ContextCompactionFeedback";
import { InteractionCard } from "./AgentInteractionPanel";
import { memo } from "react";
import { AlertCircle } from "@/shared/ui/icons";
import { useLocale } from "../../shared/hooks/useLocale";
import type { ConversationTimelineEntry } from "./buildConversationTimeline";
import { TurnBody, TurnContent } from "./TurnBody";
import { UserMessageBlock } from "./UserMessageBlock";
import { WorkLogEntry } from "./WorkLogEntry";
import { modelDisplayName } from "./modelReference";
import { SessionCloseoutCard } from "./closeout/SessionCloseoutCard";







export const TimelineEntryView = memo(function TimelineEntryView({
  entry,
  onExpandChild,
  isStreaming = false,
  isWorking = isStreaming,
  showsHiddenReasoning = false,
  reserveActions = false,
}: {
  entry: ConversationTimelineEntry;
  onExpandChild?: (sessionId: string) => void;
  isStreaming?: boolean;
  isWorking?: boolean;
  showsHiddenReasoning?: boolean;
  
  reserveActions?: boolean;
}) {
  const { locale } = useLocale();
  if (entry.kind === "compaction")
    return <ContextCompactionFeedback state={entry.state} />;
  if (entry.kind === "closeout") {
    const { report, run, interactive } = entry.closeout;
    return <SessionCloseoutCard session={entry.session} report={report} run={run} interactive={interactive} />;
  }
  if (entry.kind === "error") {
    return (
      <div
        data-error-toast="off"
        role="alert"
        className="rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm"
      >
        <div className="flex items-center gap-2 font-medium text-destructive">
          <AlertCircle size={16} aria-hidden="true" />
          {locale === "zh" ? "请求失败" : "Request failed"}
        </div>
        {entry.model && (
          <div className="mt-1 break-all text-xs text-muted-foreground">
            {entry.model}
          </div>
        )}
        <p className="mt-2 whitespace-pre-wrap break-words text-destructive">
          {entry.message}
        </p>
      </div>
    );
  }
  if (entry.kind === "model_switch") {
    return (
      <div className="flex justify-center" role="status">
        <span className="rounded-full bg-secondary/60 px-3 py-1 text-[11px] text-muted-foreground">
          {locale === "zh"
            ? `模型已从 ${modelDisplayName(entry.fromModel)} 切换至 ${modelDisplayName(entry.toModel)}`
            : `Model switched from ${modelDisplayName(entry.fromModel)} to ${modelDisplayName(entry.toModel)}`}
        </span>
      </div>
    );
  }
  if (entry.kind === "interaction")
    return (
      <InteractionCard
        interaction={entry.interaction}
        disabled={entry.disabled}
      />
    );
  if (entry.kind === "user") {
    return (
      <UserMessageBlock
        messageId={entry.id}
        content={entry.content}
        contentParts={entry.contentParts}
        references={entry.references}
      />
    );
  }

  if (entry.kind === "work_log") {
    return (
      <WorkLogEntry
        entry={entry}
        onExpandChild={onExpandChild}
      />
    );
  }

  if (entry.kind === "delegations") {
    return (
      <div className="subagent-task-stack">
        <TurnContent
          blocks={entry.blocks}
          rowKeyPrefix={entry.id}
          onExpandChild={onExpandChild}
          defaultExpanded
        />
      </div>
    );
  }

  return (
    <TurnBody
      isStreaming={isStreaming}
      isWorking={isWorking}
      showsHiddenReasoning={showsHiddenReasoning}
      turn={entry.turn}
      entryId={entry.id}
      showActions={entry.finalReply === true}
      reserveActions={reserveActions}
      onExpandChild={onExpandChild}
    />
  );
});
