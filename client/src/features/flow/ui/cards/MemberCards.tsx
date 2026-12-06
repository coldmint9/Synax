





import type {
  FlowHandoff,
  FlowSessionLink,
  FlowThreadOutcome,
  FlowThreadResult,
  FlowThreadStatus,
} from "../../../../../../packages/contracts/flow";
import type { FileLinkTarget } from "../../../agent-workspace/fileLink";
import { FlowMarkdown } from "../flow-markdown";
import { useFlowActions } from "../flow-actions";
import { FlowAvatar, IconHandoff, StatusPill, hueStyle } from "../flow-bits";
import { useCardThread, useMemberOf, useT, type FlowCardProps } from "./card-hooks";

type T = ReturnType<typeof useT>;

const OUTCOME_STATUS: Record<FlowThreadOutcome, FlowThreadStatus> = {
  done: "completed",
  partial: "waiting",
  need_input: "waiting",
  blocked: "blocked",
  failed: "failed",
  unknown: "waiting",
};

const OUTCOME_LABEL = {
  done: "flowOutcomeDone",
  partial: "flowOutcomePartial",
  need_input: "flowOutcomeNeedInput",
  blocked: "flowOutcomeBlocked",
  failed: "flowOutcomeFailed",
  unknown: "flowOutcomeUnknown",
} as const satisfies Record<FlowThreadOutcome, string>;

export function OutcomePill({ outcome }: { outcome: FlowThreadOutcome }) {
  const t = useT();
  return <StatusPill status={OUTCOME_STATUS[outcome]}>{t(OUTCOME_LABEL[outcome])}</StatusPill>;
}

const CHECK_LABEL = { passed: "flowCheckPassed", failed: "flowCheckFailed", skipped: "flowCheckSkipped" } as const;


export function ResultSummary({ result }: { result: FlowThreadResult }) {
  const t = useT();
  return (
    <div className="flow-result">
      {result.conclusion && <p className="flow-result-conclusion">{result.conclusion}</p>}
      {result.checks.length > 0 && (
        <section aria-label={t("flowResultChecks")}>
          <h4>{t("flowResultChecks")}</h4>
          <ul className="flow-checks">
            {result.checks.map((check) => (
              <li key={check.id} data-status={check.status}>
                <code title={check.command}>{check.command}</code>
                <span>{t(CHECK_LABEL[check.status])}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {result.missingChecks && result.missingChecks.length > 0 && (
        <p className="flow-result-warn">{t("flowResultMissingChecks", { list: result.missingChecks.join("、") })}</p>
      )}
      {result.unpassedChecks && result.unpassedChecks.length > 0 && (
        <p className="flow-result-warn">{t("flowResultUnpassedChecks", { list: result.unpassedChecks.join("、") })}</p>
      )}
      {result.risks.length > 0 && <ResultList title={t("flowResultRisks")} items={result.risks} />}
      {result.questions.length > 0 && <ResultList title={t("flowResultQuestions")} items={result.questions} />}


    </div>
  );
}

function ResultList({ title, items }: { title: string; items: string[] }) {
  return (
    <section aria-label={title}>
      <h4>{title}</h4>
      <ul>
        {items.map((item, i) => <li key={i}>{item}</li>)}
      </ul>
    </section>
  );
}

const SESSION_STATE = {
  preparing: "flowSessionPreparing",
  active: "flowSessionActive",
  superseded: "flowSessionSuperseded",
} as const;


export function SessionChain({ chain }: { chain?: FlowSessionLink[] }) {
  const t = useT();
  if (!chain || chain.length < 2) return null;
  return (
    <ol className="flow-session-chain" aria-label={t("flowSessionChain")}>
      {chain.map((link) => (
        <li key={link.sessionId} data-state={link.state} title={link.reason}>
          <code>{link.sessionId.slice(0, 10)}</code>
          <span>{t(SESSION_STATE[link.state])}</span>
        </li>
      ))}
    </ol>
  );
}

function handoffStateLabel(t: T, state: FlowHandoff["state"]): string {
  switch (state) {
    case "offered": return t("flowHandoffOffered");
    case "accepted": return t("flowHandoffAccepted");
    case "declined": return t("flowHandoffDeclined");
    case "expired": return t("flowHandoffExpired");
    case "withdrawn": return t("flowHandoffWithdrawn");
  }
}


export function HandoffLine({ handoff }: { handoff: FlowHandoff }) {
  const t = useT();
  const from = useMemberOf(handoff.from);
  const to = useMemberOf(handoff.to);
  return (
    <li className="flow-handoff-line" data-state={handoff.state}>
      <span>{t("flowHandoffTitle", { from: from?.name ?? handoff.from, to: to?.name ?? handoff.to })}</span>
      <em>{handoffStateLabel(t, handoff.state)}</em>
    </li>
  );
}


export function HandoffCard({ card }: FlowCardProps<"handoff">) {
  const t = useT();
  const actions = useFlowActions();
  const thread = useCardThread(card.threadId);
  const from = useMemberOf(card.data.from);
  const to = useMemberOf(card.data.to);
  const threadId = card.threadId;
  return (
    <article className="flow-card flow-handoff" data-card-id={card.cardId} style={hueStyle(to?.hue)}>
      <div className="hd">
        <IconHandoff aria-hidden="true" />
        <b>{thread?.title ?? card.data.title}</b>
        {card.data.auto && <span className="id">{t("flowHandoffAuto")}</span>}
      </div>
      <div className="bd">
        <p className="flow-handoff-who">
          {from && <FlowAvatar member={from} size="xs" />}
          <span>{t("flowHandoffTitle", { from: from?.name ?? card.data.from, to: to?.name ?? card.data.to })}</span>
          {to && <FlowAvatar member={to} size="xs" />}
        </p>
        {card.data.reason && <p>{card.data.reason}</p>}
        {card.data.summary && <p className="flow-handoff-summary">{card.data.summary}</p>}
      </div>
      <div className="ft">
        <span className="flow-handoff-state" data-state={card.data.state}>{handoffStateLabel(t, card.data.state)}</span>
        {threadId && (
          <button type="button" className="flow-link-btn" onClick={() => actions.openThread(threadId)}>
            {t("flowViewThread")}
          </button>
        )}
      </div>
    </article>
  );
}






export function PostDetail({ detail, openFile }: {
  detail?: { title: string; body: string };
  openFile?: (target: FileLinkTarget) => void;
}) {
  if (!detail?.body.trim()) return null;
  return (
    <section className="flow-post-detail">
      <p className="flow-post-detail-title" title={detail.title}>{detail.title}</p>
      <FlowMarkdown className="feed-prose flow-md" content={detail.body} openFile={openFile} />
    </section>
  );
}

export interface FlowPeerMeta {
  kind: "request" | "reply" | "inform";
  to: string;
  outcome?: "answered" | "declined";
}


const PEER_LINE_MARKS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\s*(?:`{3,}|~{3,})[^`]*$/, ""],
  [/^\s*>+\s*/, ""],
  [/^#{1,6}\s+/, ""],
  [/^(?:[-*+]|\d{1,9}[.)])\s+/, ""],
  [/^(?:[-*_]\s*){3,}$/, ""],
];


const PEER_INLINE_MARKS: ReadonlyArray<readonly [RegExp, string]> = [
  [/!\[([^\]]*)\]\([^)]*\)/g, "$1"],
  [/\[([^\]]*)\]\([^)]*\)/g, "$1"],
  [/`+([^`]*)`+/g, "$1"],
  [/(\*\*|__)(.+?)\1/g, "$2"],
  [/~~(.+?)~~/g, "$1"],
  [/\*(?!\s)([^*\n]+?)(?<!\s)\*/g, "$1"],
];








export function peerSummary(text: string): string {
  const blocks = text
    .split(/\r?\n/)
    .map((line) => {
      let plain = line;
      for (const [pattern, replacement] of PEER_LINE_MARKS) plain = plain.replace(pattern, replacement);
      return plain;
    })
    .join(" ");
  let inline = blocks;
  for (const [pattern, replacement] of PEER_INLINE_MARKS) inline = inline.replace(pattern, replacement);
  return inline
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[*`\s]+|[*`\s]+$/g, "");
}





export function PeerLine({ from, peer, text }: { from: string; peer: FlowPeerMeta; text: string }) {
  const t = useT();
  const sender = useMemberOf(from);
  const receiver = useMemberOf(peer.to);
  const verb = peer.outcome === "declined"
    ? t("flowPeerDeclined")
    : peer.kind === "request" ? t("flowPeerRequest") : peer.kind === "reply" ? t("flowPeerReply") : t("flowPeerInform");
  const senderName = sender?.name ?? from;
  const receiverName = receiver?.name ?? peer.to;
  const summary = peerSummary(text);
  return (
    <details
      className="flow-peer"
      data-kind={peer.kind}
      data-outcome={peer.outcome}
      style={{ ...hueStyle(sender?.hue), ["--h2" as string]: receiver?.hue ?? 250 }}
    >
      <summary aria-label={`${senderName} → ${receiverName} ${verb}：${summary}`}>
        <FlowAvatar member={sender ?? { name: from, hue: 250 }} size="xs" />
        <b>{senderName}</b>
        <span className="flow-peer-wire" aria-hidden="true">→</span>
        <FlowAvatar member={receiver ?? { name: peer.to, hue: 250 }} size="xs" />
        <b>{receiverName}</b>
        <em>{verb}</em>
        <span className="txt">{summary}</span>
      </summary>
      <FlowMarkdown className="feed-prose flow-md flow-peer-full" content={text} />
    </details>
  );
}
