import { memo, useId } from "react";
import { Button } from "@headlessui/react";
import { ChevronDown } from "@/shared/ui/icons";
import { useShellStore } from "../../shared/state/shellStore";
import { useLocale } from "../../shared/hooks/useLocale";
import type { ConversationTimelineEntry } from "./buildConversationTimeline";
import { formatWorkDuration } from "./activityText";
import { ActivityDisclosure } from "./ActivityDisclosure";
import { TurnContent } from "./TurnBody";
import { useActivityDisclosure } from "./useActivityDisclosure";

type WorkLogEntryData = Extract<ConversationTimelineEntry, { kind: "work_log" }>;
interface Props {
  entry: WorkLogEntryData;
  onExpandChild?: (sessionId: string) => void;
}

















export const WorkLogEntry = memo(function WorkLogEntry({
  entry,
  onExpandChild,
}: Props) {
  const { locale, t } = useLocale();
  const showThinking = useShellStore(
    (state) => state.preferences.sessionShowThinking,
  );
  const blocks = entry.turns
    .flatMap((turn) => turn.blocks)
    .filter((block) => showThinking || block.type !== "thinking");
  const [expanded, toggle] = useActivityDisclosure(`work-log:${entry.id}`, false);
  const id = useId();
  const duration = formatWorkDuration(entry.stats.elapsedMs, locale);
  const label = duration
    ? t("sessionWorkLogElapsed", { duration })
    : t("sessionWorkLog");

  return (
    <section
      className="session-activity-group session-work-log"
      data-expanded={expanded}
    >
      <Button
        type="button"
        className="session-process-trigger"
        onClick={toggle}
        aria-expanded={expanded}
        aria-controls={id}
      >
        <span className="session-process-summary">{label}</span>
        <ChevronDown
          size={14}
          className="session-process-chevron"
          aria-hidden="true"
        />
      </Button>
      <ActivityDisclosure open={expanded} id={id} className="session-process-window">
        {

}
        <TurnContent
          blocks={blocks}
          rowKeyPrefix={entry.id}
          onExpandChild={onExpandChild}
          defaultExpanded
        />
      </ActivityDisclosure>
    </section>
  );
});

export type { WorkLogEntryData };
