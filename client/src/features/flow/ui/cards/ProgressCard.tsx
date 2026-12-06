import { useState } from "react";
import { Button } from "../../../../shared/ui/ui/Button";
import { Progress } from "../../../../shared/ui/ui/Progress";
import { useFlowStore } from "../../data/flow-store";
import type { FlowActivityPoint } from "../../data/flow-types";
import { flowDisplayState } from "../../data/flow-thread-state";
import { useFlowActions } from "../flow-actions";
import {
  FLOW_POINT_LABEL,
  threadStatusLabel,
  IconCheck,
  IconDown,
  IconMsg,
  IconPause,
  IconPlay,
  IconRight,
  IconZap,
  PointIcon,
  StatusPill,
  clockOf,
} from "../flow-bits";
import { useCardAction, useCardThread, useT, type FlowCardProps } from "./card-hooks";


const FOLDED_POINTS = 3;

function stepsPercent(steps: { state: string }[] | undefined): number | undefined {
  if (!steps?.length) return undefined;
  const done = steps.filter((s) => s.state === "done").length;
  return (done / steps.length) * 100;
}







export function ProgressCard({ card }: FlowCardProps<"progress">) {
  const t = useT();
  const actions = useFlowActions();
  const thread = useCardThread(card.threadId);
  const live = useFlowStore((s) => s.channels[actions.channelId]?.liveCards[card.cardId]);
  const { busy, run } = useCardAction(card);
  const [open, setOpen] = useState(false);
  const status = thread?.status ?? (card.state === "resolved" ? "completed" : "running");
  const state = flowDisplayState(status);
  const steps = thread?.steps ?? [];
  const label = threadStatusLabel(status, thread?.reason);
  const measured = label === "flowStatusAwaitingVerification" ? undefined : status === "completed" ? 100 : live?.percent ?? stepsPercent(thread?.steps);
  const percent = measured === undefined ? undefined : Math.max(0, Math.min(100, measured));
  const statusText = status === "running" && percent !== undefined ? `${Math.round(percent)}%` : t(label);
  const points = live?.points ?? [];
  const counts = live?.counts;
  const shown = open ? points : points.slice(-FOLDED_POINTS);
  const activity = status === "running" && live?.activity && !shown.some((p) => p.state === "running" && p.text === live.activity)
    ? live.activity
    : undefined;
  const threadId = card.threadId;
  const canPause = status === "running" || status === "queued";
  const canResume = status === "paused";

  if (status === "completed") {
    return (
      <div className="flow-mini-done" data-card-id={card.cardId} data-card-thread={threadId}>
        <IconCheck />
        <b>{thread?.title ?? card.data.title}</b>
        <span>· {t("flowStatusCompleted")}</span>
        {threadId && (
          <Button variant="ghost" size="xs" onClick={() => actions.openThread(threadId)}>{t("flowDetails")}</Button>
        )}
      </div>
    );
  }

  return (
    <article className="flow-card" data-state={state} data-card-id={card.cardId} data-card-thread={threadId}>
      <div className="hd">
        <b>{thread?.title ?? card.data.title}</b>
        {threadId && <span className="id">{threadId.slice(0, 8)}</span>}
        <StatusPill status={status}>{statusText}</StatusPill>
      </div>
      <div className="bd">
        {percent !== undefined && (
          <Progress
            value={percent}
            aria-label={`${Math.round(percent)}%`}
            className="flow-prog"
            tone={state === "wait" ? "warning" : state === "done" ? "success" : "accent"}
          />
        )}
        {steps.length > 0 && (
          <ol className="flow-steps">
            {steps.map((step, index) => (
              <li key={index} data-s={step.state}>{step.text}</li>
            ))}
          </ol>
        )}
        {activity && (
          <p className="flow-live"><IconZap /><span>{activity}</span></p>
        )}
        {thread?.reason && (status === "blocked" || status === "failed") && <p className="flow-reason">{thread.reason}</p>}
        {(shown.length > 0 || (counts && counts.all > 0)) && (
          <button type="button" className="flow-ledger-t" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? <IconDown /> : <IconRight />}
            <span>{t("flowPointsAll", { n: counts?.all ?? points.length })}</span>
            {counts && counts.writes > 0 && <span>· {t("flowPointsWrites", { n: counts.writes })}</span>}
            {counts && counts.risky > 0 && <span data-k="high">· {t("flowPointsRisky", { n: counts.risky })}</span>}
            {counts && counts.failed > 0 && <span data-k="failed">· {t("flowPointsFailed", { n: counts.failed })}</span>}
          </button>
        )}
        {shown.length > 0 && <FlowPoints points={shown} />}
      </div>
      <div className="ft">
        {status === "blocked" && (
          <Button variant="primary" size="sm" disabled={Boolean(busy)} onClick={() => void run("retry")}>
            {t("flowRetry")}
          </Button>
        )}
        {threadId && (
          <Button variant="tertiary" size="sm" onClick={() => actions.replyTo(threadId)}>
            <IconMsg />{t("flowAddRequirement")}
          </Button>
        )}
        {threadId && canPause && (
          <Button variant="ghost" size="sm" onClick={() => void actions.control(threadId, "pause")}>
            <IconPause />{t("flowPause")}
          </Button>
        )}
        {threadId && canResume && (
          <Button variant="ghost" size="sm" onClick={() => void actions.control(threadId, "resume")}>
            <IconPlay />{t("flowResume")}
          </Button>
        )}
        <span className="grow" />
        {threadId && (
          <Button variant="ghost" size="sm" onClick={() => actions.openThread(threadId)}>
            {t("flowDetails")}<IconRight />
          </Button>
        )}
      </div>
    </article>
  );
}

function FlowPoints({ points }: { points: FlowActivityPoint[] }) {
  const t = useT();
  return (
    <ol className="flow-ledger" aria-live="polite">
      {points.map((point) => (
        <li key={point.id} className="flow-lg" data-k={point.kind} data-s={point.state}>
          <span className="k" aria-label={t(FLOW_POINT_LABEL[point.kind])}><PointIcon kind={point.kind} /></span>
          <span className="x" title={point.text}>{point.text}</span>
          <time dateTime={point.at}>{clockOf(point.at, true)}</time>
        </li>
      ))}
    </ol>
  );
}
