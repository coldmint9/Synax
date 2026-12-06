import { memo, useId, useMemo } from "react";
import { Bot, ChevronDown } from "@/shared/ui/icons";
import { Button as HeadlessButton } from "@headlessui/react";
import { useLocale } from "../../shared/hooks/useLocale";
import { ActivityStatus } from "../../shared/ui/beautiful-ui/ActivityStatus";
import type { ToolCallView } from "./buildInterleavedTurns";
import { conversationToolPresentation } from "./conversationActivity";
import { ShellCommandDetails } from "./ShellCommandDetails";
import { ToolOutputDetails } from "./ToolOutputDetails";
import { toolOutputCard } from "./toolOutputView";
import { shellCommandFromInput, shellOutputFromResult } from "./shellCommandIo";
import type { ToolFileLinks } from "./fileLink";
import { activityPreview } from "./activityText";
import { useActivityDisclosure } from "./useActivityDisclosure";
import { ExecutionProgressLabel } from "./ExecutionProgressLabel";
import { ActivityDisclosure } from "./ActivityDisclosure";
import { ToolCallMediaStrip } from "./ToolCallMediaStrip";
import {
  isSubagentMessageNotSent,
  toolCallDisplayStatus,
  toolCallInputDisplay,
  type SubagentTarget,
} from "./toolCallPresentation";
import { useTranscriptSession } from "./SessionTranscriptContext";
import { openWorkspaceSubagent } from "./state/sessionWorkspaceStore";

interface Props {
  call: ToolCallView;
  rememberKey?: string;
  
  fileLinks?: ToolFileLinks;
}

export function SubagentObjectButton({ target }: { target: SubagentTarget }) {
  const { locale } = useLocale();
  const { sessionId } = useTranscriptSession();
  const childSessionId = target.id;
  const label = locale === "zh"
    ? `打开${target.subject}会话`
    : `Open ${target.subject} conversation`;
  const content = (
    <>
      <Bot size={13} strokeWidth={2} aria-hidden="true" />
      <span>{target.subject}</span>
    </>
  );
  if (!sessionId || !childSessionId) {
    return <span className="bui-subagent-object" title={label}>{content}</span>;
  }
  return (
    <button
      type="button"
      className="bui-subagent-object"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        openWorkspaceSubagent(sessionId, childSessionId, target.subject);
      }}
    >
      {content}
    </button>
  );
}

export const ToolCallSummaryLine = memo(function ToolCallSummaryLine({
  call,
  rememberKey,
  fileLinks,
}: Props) {
  const { t, locale } = useLocale();
  const [open, toggle] = useActivityDisclosure(rememberKey ? `${rememberKey}:tool:${call.id}` : undefined);
  const detailsId = useId();
  const presentation = useMemo(() => conversationToolPresentation(call, locale), [call, locale]);
  
  
  const card = useMemo(
    () => toolOutputCard(call, locale, presentation.target),
    [call, locale, presentation.target],
  );
  const hasDetails = Boolean(call.inputSummary || call.outputSummary || card);
  const expandable = hasDetails;
  const expanded = expandable && open;
  const status = toolCallDisplayStatus(call);
  const failed = status === "failed" || status === "denied";
  const notSent = isSubagentMessageNotSent(call);
  
  const exceptional = !notSent && !["completed", "running", "pending"].includes(status);
  
  const failure = failed ? activityPreview(call.outputSummary, 180) : "";
  
  
  
  
  const commandTarget = presentation.action === "run" || Boolean(presentation.fullTarget);
  const fileTarget =
    presentation.filePath && fileLinks
      ? fileLinks.resolve(presentation.filePath)
      : null;
  const target = fileTarget ? (
    <button
      type="button"
      className="bui-tool-target"
      data-file="true"
      title={presentation.target}
      onClick={() => fileLinks?.open(fileTarget)}
    >
      {presentation.displayTarget}
    </button>
  ) : (
    <span className="bui-tool-target" title={presentation.target}>
      {expanded ? presentation.target : presentation.displayTarget}
    </span>
  );
  const subagentLabelParts = presentation.subagent
    ? (() => {
        const index = presentation.label.indexOf(presentation.subagent.subject);
        return index < 0
          ? null
          : {
              before: presentation.label.slice(0, index),
              after: presentation.label.slice(index + presentation.subagent.subject.length),
            };
      })()
    : null;
  const copy = notSent ? (
    <span className="bui-tool-copy">
      <span className="bui-tool-result" data-tool-blocked title={t("activitySubagentMessageNotSent")}>
        {t("activitySubagentMessageNotSent")}
      </span>
    </span>
  ) : (
    <span className="bui-tool-copy">
      <span className="bui-tool-label">{subagentLabelParts?.before ?? presentation.label}</span>
      {(presentation.additions > 0 || presentation.deletions > 0) && (
        <span className="bui-tool-diff">+{presentation.additions} -{presentation.deletions}</span>
      )}
      {expanded && !fileTarget && !commandTarget && target}
      {failure && (
        <span className="bui-tool-result" data-tool-failure title={failure}>
          {failure}
        </span>
      )}
    </span>
  );
  const meta =
    exceptional || expandable || call.execution?.phase === "queued_resources" || call.execution?.phase === "cancelling" ? (
      <span className="bui-tool-meta">
        {call.status === "running" && call.execution && call.execution.phase !== "waiting_model"
          ? <ExecutionProgressLabel progress={call.execution} />
          : exceptional ? <ActivityStatus status={status} /> : null}
        {expandable && <ChevronDown size={12} className="bui-chevron" aria-hidden="true" />}
      </span>
    ) : null;
  const details = (
    <ActivityDisclosure open={expanded} id={detailsId}>
      <div className="bui-tool-details">
        {presentation.action === "run" ? (
          <ShellCommandDetails
            command={shellCommandFromInput(call.inputSummary) || presentation.fullTarget || presentation.target}
            output={shellOutputFromResult(call.outputSummary, call.outputRef)}
            locale={locale}
          />
        ) : card ? (
          <ToolOutputDetails card={card} />
        ) : (
          <>
            {call.inputSummary && <div><div className="bui-tool-detail-label">{t("activityToolInput")}</div><pre>{toolCallInputDisplay(call.inputSummary)}</pre></div>}
            {call.outputSummary && <div><div className="bui-tool-detail-label">{t("activityToolOutput")}</div><pre>{call.outputSummary}</pre></div>}
          </>
        )}
      </div>
    </ActivityDisclosure>
  );
  
  const media = <ToolCallMediaStrip calls={[call]} />;

  if (fileTarget) {
    return (
      <div className="bui-tool" data-tool-status={status} data-expanded={expanded}>
        <div className="bui-tool-trigger bui-tool-trigger--split">
          {expandable ? (
            <HeadlessButton
              type="button"
              onClick={toggle}
              aria-expanded={expanded}
              aria-controls={detailsId}
              className="bui-tool-disclosure"
            >
              {copy}
            </HeadlessButton>
          ) : (
            <div className="bui-tool-disclosure">
              {copy}
            </div>
          )}
          {expanded && target}
          {meta}
        </div>
        {media}
        {details}
      </div>
    );
  }

  const heading = (
    <>
      {copy}
      {meta}
    </>
  );
  const subagentHeading = subagentLabelParts && presentation.subagent ? (
    <div className="bui-tool-trigger bui-tool-trigger--subagent">
      {expandable ? (
        <HeadlessButton
          type="button"
          onClick={toggle}
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={notSent ? t("activitySubagentMessageNotSent") : presentation.label}
          className="bui-tool-disclosure"
        >
          {copy}
          {!notSent && <span className="bui-tool-label">{subagentLabelParts.after}</span>}
          {meta}
        </HeadlessButton>
      ) : (
        <div className="bui-tool-disclosure">
          {copy}
          {!notSent && <span className="bui-tool-label">{subagentLabelParts.after}</span>}
          {meta}
        </div>
      )}
      <SubagentObjectButton target={presentation.subagent} />
    </div>
  ) : null;
  return (
    <div className="bui-tool" data-tool-status={status} data-expanded={expanded}>
      {subagentHeading ?? (expandable ? (
        <HeadlessButton type="button" onClick={toggle} aria-expanded={expanded} aria-controls={detailsId} className="bui-tool-trigger">
          {heading}
        </HeadlessButton>
      ) : <div className="bui-tool-trigger">{heading}</div>)}
      {media}
      {details}
    </div>
  );
});
