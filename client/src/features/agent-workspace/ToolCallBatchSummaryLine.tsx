import { useId, useMemo } from "react";
import { ChevronRight, ChevronDown } from "@/shared/ui/icons";
import { Button as HeadlessButton } from "@headlessui/react";
import { useLocale } from "../../shared/hooks/useLocale";
import { ActivityStatus } from "../../shared/ui/beautiful-ui/ActivityStatus";
import { ToolCallSummaryLine } from "./ToolCallSummaryLine";
import {
  aggregateToolStatus,
  isSubagentMessageNotSent,
  toolCallDisplayStatus,
  toolCallPresentation,
} from "./toolCallPresentation";
import type { ToolCallBatch } from "./toolCallUtils";
import { activityPreview } from "./activityText";
import { useActivityDisclosure } from "./useActivityDisclosure";
import { ActivityDisclosure } from "./ActivityDisclosure";
import { ToolCallMediaStrip } from "./ToolCallMediaStrip";

interface Props {
  batch: ToolCallBatch;
  rememberKey?: string;
}

export function ToolCallBatchSummaryLine({ batch, rememberKey }: Props) {
  const { locale, t } = useLocale();
  const [open, toggle] = useActivityDisclosure(rememberKey ? `${rememberKey}:batch:${batch.calls[0]?.id}` : undefined);
  const expanded = open;
  const detailsId = useId();
  const { calls } = batch;
  const presentation = useMemo(() => toolCallPresentation(calls[0], locale), [calls, locale]);
  const status = aggregateToolStatus(calls);
  const failed = calls.find((call) => ["failed", "denied"].includes(toolCallDisplayStatus(call)));
  const failurePreview = failed?.outputSummary ? activityPreview(failed.outputSummary, 180) : "";
  const notSent = !expanded && status === "blocked" && calls.some(isSubagentMessageNotSent);

  if (calls.length === 1) return <ToolCallSummaryLine call={calls[0]} rememberKey={rememberKey} />;

  const heading = (
    <>
      <span className="bui-tool-copy">
        {!notSent && <span className="bui-tool-label" title={presentation.name}>{presentation.name}</span>}
        {!expanded && notSent ? (
          <span className="bui-tool-result" data-tool-blocked title={t("activitySubagentMessageNotSent")}>
            {t("activitySubagentMessageNotSent")}
          </span>
        ) : !expanded && failurePreview ? (
          <span className="bui-tool-result" data-tool-failure title={failurePreview}>{failurePreview}</span>
        ) : null}
      </span>
      <span className="bui-tool-meta">
        <span className="bui-tool-count">{locale === "zh" ? `${calls.length} 次调用` : `${calls.length} calls`}</span>
        {!notSent && <ActivityStatus status={status} />}
        {expanded ? (
          <ChevronDown size={11} className="bui-chevron" aria-hidden="true" />
        ) : (
          <ChevronRight size={11} className="bui-chevron" aria-hidden="true" />
        )}
      </span>
    </>
  );

  return (
    <div className="bui-tool" data-tool-status={status}>
      <HeadlessButton
        type="button"
        onClick={toggle}
        className="bui-tool-trigger"
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
      >
        {heading}
      </HeadlessButton>
      {!expanded && <ToolCallMediaStrip calls={calls} />}
      <ActivityDisclosure open={expanded} id={detailsId}>
        <div className="bui-tool-batch-body">
          {calls.map((call) => (
            <ToolCallSummaryLine key={call.id} call={call} rememberKey={rememberKey} />
          ))}
        </div>
      </ActivityDisclosure>
    </div>
  );
}
