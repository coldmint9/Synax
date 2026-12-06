import { Button } from "../../../../shared/ui/ui/Button";
import { flowResultSupportsCompletion } from "../../../../../../packages/contracts/flow";
import { useFlowStore } from "../../data/flow-store";
import { useFlowActions } from "../flow-actions";
import { FlowAvatar, FlowStamp, IconCheck, StatusPill, hueStyle } from "../flow-bits";
import { useCardAction, useCardThread, useMemberOf, useT, type FlowCardProps } from "./card-hooks";
import { HandoffLine, OutcomePill, ResultSummary, SessionChain } from "./MemberCards";
import { Folded } from "./Folded";
import { ProgressCard } from "./ProgressCard";
import { ResultBody } from "./ResultBody";

function ThreadActions({ threadId, replyLabel }: { threadId: string; replyLabel?: string }) {
  const actions = useFlowActions();
  const t = useT();
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => actions.openThread(threadId)}>{t("flowViewThread")}</Button>
      {replyLabel !== undefined && <Button variant="ghost" size="sm" onClick={() => actions.replyTo(threadId)}>{replyLabel}</Button>}
    </>
  );
}

export function ResultCard({ card, inThread }: FlowCardProps<"result"> & { inThread?: boolean }) {
  const t = useT();
  const thread = useCardThread(card.threadId);
  const { busy, error, run } = useCardAction(card);
  const merged = card.state === "resolved" && card.resolution === "merge";
  const files = card.data.files ?? [];
  
  const workspace = card.data.workspace;
  const landable = files.length > 0 || Boolean(workspace?.mergesInto);
  const threadId = card.threadId;
  const structured = card.data.result;
  const awaitingVerification = Boolean(structured?.missingChecks?.length || structured?.unpassedChecks?.length);
  const handoffs = card.data.handoffs ?? [];
  return (
    <article className="flow-card" data-card-id={card.cardId}>
      <div className="hd">
        {!awaitingVerification && <span className="ok-i"><IconCheck /></span>}
        <b>{thread?.title ?? card.data.title}</b>
        {threadId && <span className="id">{threadId.slice(0, 8)}</span>}
        {awaitingVerification ? <StatusPill status="waiting">{t("flowStatusAwaitingVerification")}</StatusPill> : structured ? (
          <OutcomePill outcome={structured.outcome === "done" && !flowResultSupportsCompletion(structured) ? "partial" : structured.outcome} />
        ) : (
          <StatusPill status="completed">{t("flowStatusCompleted")}</StatusPill>
        )}
      </div>
      {structured ? (
        <>
          <ResultSummary result={structured} />
          {card.data.body?.trim() && (
            <details className="flow-session-text">
              <summary>{t("flowSessionText")}</summary>
              <ResultBody body={card.data.body} />
            </details>
          )}
          <SessionChain chain={card.data.sessionChain} />
          {handoffs.length > 0 && (
            <ul className="flow-handoffs">
              {handoffs.map((handoff) => <HandoffLine key={handoff.id} handoff={handoff} />)}
            </ul>
          )}
        </>
      ) : (
        <ResultBody body={card.data.body} summary={card.data.summary} />
      )}
      {files.length > 0 && (
        <Folded long={files.length > 6}>
          <ul className="flow-files">
            {files.map((file) => (
              <li key={file.path}>
                <code title={file.path}>{file.path}</code>
                <span className="a" aria-label={t("flowLinesAdded", { n: file.added })}>+{file.added}</span>
                <span className="d" aria-label={t("flowLinesDeleted", { n: file.deleted })}>−{file.deleted}</span>
              </li>
            ))}
          </ul>
        </Folded>
      )}
      {error && (
        <p className="err" role="alert">{t("flowMergeFailed", { reason: error })}</p>
      )}
      <div className="ft">
        {landable && (merged ? (
          <FlowStamp tone="ok">{t("flowMerged")}</FlowStamp>
        ) : (
          <Button
            variant="primary"
            size="sm"
            disabled={Boolean(busy)}
            title={t("flowMergeHint")}
            onClick={() => void run("merge")}
          >
            {t("flowMerge")}
          </Button>
        ))}
        {threadId && !inThread && <ThreadActions threadId={threadId} replyLabel={t("flowContinue")} />}
      </div>
    </article>
  );
}

export function ReportCard({ card }: FlowCardProps<"report">) {
  const t = useT();
  const { pass, fail } = card.data;
  const all = pass + fail;
  const threadId = card.threadId;
  return (
    <article className="flow-card" data-card-id={card.cardId}>
      <div className="hd">
        <span className="ok-i"><IconCheck /></span>
        <b>{card.data.title}</b>
      </div>
      <div className="bd">
        <div className="flow-split" aria-hidden="true">
          <i style={{ flex: Math.max(pass, 0.0001) }} />
          {fail > 0 && <i className="f" style={{ flex: Math.max(fail, all * 0.03) }} />}
        </div>
        <div className="flow-nums">
          <span><b>{pass}</b>{t("flowPassed")}</span>
          <span><b>{fail}</b>{t("flowFailedCount")}</span>
        </div>
      </div>
      <div className="ft">
        {threadId && <ThreadActions threadId={threadId} replyLabel={fail > 0 ? t("flowFixFailures") : undefined} />}
      </div>
    </article>
  );
}

const W = 300;
const H = 60;

export function trendPath(points: readonly number[]): string {
  if (points.length < 2) return "";
  const max = Math.max(...points);
  const min = Math.min(...points);
  return points
    .map((v, i) => {
      const x = (i / (points.length - 1)) * W;
      const y = H - 4 - ((v - min) / (max - min || 1)) * (H - 10);
      return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

export function TrendCard({ card }: FlowCardProps<"trend">) {
  const t = useT();
  const thread = useCardThread(card.threadId);
  const owner = useMemberOf(thread?.ownerAgentId);
  const pts = card.data.points;
  const d = trendPath(pts);
  const last = pts[pts.length - 1] ?? 0;
  const first = pts[0] ?? 0;
  const change = first ? Math.round(((last - first) / first) * 100) : 0;
  const threadId = card.threadId;
  return (
    <article className="flow-card" style={hueStyle(owner?.hue ?? 212)} data-card-id={card.cardId}>
      <div className="hd">
        <b>{card.data.title}</b>
        {card.data.caption && <span className="id">{card.data.caption}</span>}
      </div>
      <div className="bd">
        {d && (
          <svg className="flow-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            <path className="ar" d={`${d} L${W} ${H} L0 ${H} Z`} />
            <path d={d} />
          </svg>
        )}
        <div className="flow-nums">
          <span><b>{last}</b>{t("flowLatest")}</span>
          <span><b>{change >= 0 ? "+" : ""}{change}%</b>{t("flowSinceStart")}</span>
        </div>
      </div>
      <div className="ft">
        {threadId && <ThreadActions threadId={threadId} replyLabel={t("flowChangeMetric")} />}
      </div>
    </article>
  );
}



function useThreadProgress(threadId: string) {
  const actions = useFlowActions();
  return useFlowStore((s) => {
    for (const card of Object.values(s.channels[actions.channelId]?.cards ?? {})) {
      if (card.kind === "progress" && card.threadId === threadId) return card;
    }
    return undefined;
  });
}

function DigestThread({ threadId }: { threadId: string }) {
  const thread = useCardThread(threadId);
  const progress = useThreadProgress(threadId);
  const owner = useMemberOf(thread?.ownerAgentId);
  const card = progress ?? (thread ? {
    cardId: `digest:${threadId}`,
    kind: "progress" as const,
    threadId,
    revision: thread.revision,
    state: "open" as const,
    data: { title: thread.title },
  } : null);
  if (!card) return null;
  return (
    <div className="flow-digest-thread" style={hueStyle(owner?.hue)}>
      {owner && (
        <div className="who">
          <FlowAvatar member={owner} size="xs" />
          <b>{owner.name}</b>
        </div>
      )}
      <ProgressCard card={card} />
    </div>
  );
}



export function DigestCard({ card }: FlowCardProps<"digest">) {
  const t = useT();
  
  if (card.data.threadIds.length === 0)
    return <div className="flow-digest flow-digest-empty" data-card-id={card.cardId} role="status">{t("flowDigestEmpty")}</div>;
  return (
    <div className="flow-digest" data-card-id={card.cardId}>
      {card.data.threadIds.map((id) => <DigestThread key={id} threadId={id} />)}
    </div>
  );
}
