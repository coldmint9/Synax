import {
  createContext,
  lazy,
  memo,
  Suspense,
  useContext,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { motion } from "motion/react";
import { Link } from "react-router-dom";
import { Virtualizer, type VirtualizerHandle } from "virtua";
import { useShallow } from "zustand/react/shallow";
import type { FlowPeerReceipt } from "../../../../../packages/contracts/flow";
import { PeerReceiptRow } from "./PeerReceiptRow";
import { peerRowKey } from "../data/flow-peer-history";
import { isUserVisibleFlowEvent } from "../../../../../packages/contracts/flow";
import { createFrameCoalescer, observeResize } from "../../../shared/core/dom";
import { Magnetic } from "../../../shared/design/animateMotion";
import { useLocale } from "../../../shared/hooks/useLocale";
import { useFlowStore } from "../data/flow-store";
import type { FlowCard, FlowMemberWork, FlowOutboxItem, FlowRouteReceipt, FlowRowEvent } from "../data/flow-types";
import { FlowCardSlot } from "./cards/registry";
import { useFlowActions } from "./flow-actions";
import { FlowAttachments } from "./flow-attachments";
import { FoldableText } from "./flow-fold";
import { FlowMarkdown } from "./flow-markdown";
import { isFlowNarration, channelThinking, type FlowThinker } from "./flow-thinking";
import { ThinkingBubble } from "./ThinkingBubble";
import {
  FLOW_POINT_LABEL,
  FlowAvatar,
  IconDown,
  IconRight,
  PointIcon,
  TypingDots,
  clockOf,
  hueStyle,
} from "./flow-bits";
import { FLOW_ENTER, FLOW_REST, FLOW_SEND_IN, useFlowMotion } from "./flow-motion";


const PIN_SLACK = 140;
const PAGE_TRIGGER = 240;

const InlineVisualization = lazy(() =>
  import("../../visualizations/InlineVisualization").then(({ InlineVisualization }) => ({ default: InlineVisualization })),
);

export type StreamItem =
  | { key: string; kind: "event"; event: FlowRowEvent; cont: boolean; day?: string }
  | { key: string; kind: "peers"; direction: "sent" | "received"; peers: string[]; day?: string; at: string }
  | { key: string; kind: "pending"; item: FlowOutboxItem; day?: string }
  | { key: string; kind: "typing"; agentId: string; since?: string };

export interface ChatStreamHandle {
  toBottom: () => void;
}


function dayKey(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function actorKey(event: FlowRowEvent): string {
  return event.actor.kind === "agent" ? `a:${event.actor.agentId}` : event.actor.kind;
}

















export function buildStreamItems(
  window: readonly FlowRowEvent[],
  pending: readonly FlowOutboxItem[],
  thinkers: readonly FlowThinker[],
  peerReceipts: readonly FlowPeerReceipt[] = [],
  owner?: string,
  directId?: string,
): StreamItem[] {
  const items: StreamItem[] = [];
  let lastDay = "";
  let prev: FlowRowEvent | undefined;
  const pushPending = (item: FlowOutboxItem, at: string) => {
    const day = dayKey(at);
    items.push({ key: `c${item.clientMessageId}`, kind: "pending", item, day: day !== lastDay ? at : undefined });
    lastDay = day;
    
    
    prev = undefined;
  };
  
  const failed = pending
    .filter((item) => item.status === "failed")
    .map((item) => ({ item, at: new Date(item.createdAt).toISOString(), ms: new Date(item.createdAt).getTime() }))
    .sort((a, b) => a.ms - b.ms);
  let next = 0;
  const pushFailuresBefore = (eventMs: number) => {
    while (next < failed.length && failed[next].ms < eventMs) {
      const entry = failed[next++];
      pushPending(entry.item, entry.at);
    }
  };
  let nextPeer = 0;
  const pushPeersThrough = (at?: string) => {
    while (nextPeer < peerReceipts.length && (!at || peerReceipts[nextPeer].at <= at)) {
      const row = peerReceipts[nextPeer++];
      if (row.from !== owner && row.to !== owner) continue;
      pushFailuresBefore(Date.parse(row.at));
      const day = dayKey(row.at);
      const direction = owner === row.from ? "sent" : "received";
      const peer = direction === "sent" ? row.to : row.from;
      const last = items[items.length - 1];
      if (last?.kind === "peers" && last.direction === direction && day === lastDay
        && Date.parse(row.at) - Date.parse(last.at) < 120_000) {
        if (!last.peers.includes(peer)) last.peers.push(peer);
      } else {
        items.push({ kind: "peers", key: peerRowKey(row), direction, peers: [peer], at: row.at, day: day !== lastDay ? row.at : undefined });
      }
      lastDay = day;
    }
  };
  for (const event of window) {
    if (isFlowNarration(event) || !isUserVisibleFlowEvent(event)) continue;
    pushPeersThrough(event.at);
    pushFailuresBefore(Date.parse(event.at));
    const day = dayKey(event.at);
    const isRow = event.type === "message.posted" || event.type === "card.posted";
    const cont = Boolean(
      isRow && prev && day === lastDay && actorKey(prev) === actorKey(event) && event.actor.kind === "agent"
      && (prev.type === "message.posted" || prev.type === "card.posted"),
    );
    items.push({ key: directId && event.channelId !== directId ? `p:${event.channelId}:${event.seq}` : `e${event.seq}`, kind: "event", event, cont, day: day !== lastDay ? event.at : undefined });
    lastDay = day;
    prev = event;
  }
  pushPeersThrough();
  
  
  for (; next < failed.length; next++) pushPending(failed[next].item, failed[next].at);
  for (const item of pending) {
    if (item.status === "failed") continue;
    pushPending(item, new Date(item.createdAt).toISOString());
  }
  
  for (const thinker of thinkers) {
    items.push({ key: `t${thinker.agentId}`, kind: "typing", agentId: thinker.agentId, since: thinker.since });
  }
  return items;
}

function DayDivider({ at }: { at: string }) {
  const { t, locale } = useLocale();
  const d = new Date(at);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  const label = dayKey(at) === dayKey(today.toISOString())
    ? t("flowToday")
    : dayKey(at) === dayKey(yesterday.toISOString())
      ? t("flowYesterday")
      : d.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" });
  return <div className="flow-day">{label}</div>;
}

const NO_RECEIPTS: FlowRouteReceipt[] = [];

const NO_WORK: Record<string, FlowMemberWork> = {};










export const WorkingStrip = memo(function WorkingStrip({ messageId }: { messageId: string }) {
  const actions = useFlowActions();
  const receipts = useFlowStore((s) => s.channels[actions.channelId]?.receipts[messageId] ?? NO_RECEIPTS);
  const work = useFlowStore((s) => s.channels[actions.channelId]?.memberWork ?? NO_WORK);
  const active = receipts
    .map((receipt) => (receipt.agentId ? work[receipt.agentId] : undefined))
    .filter((item): item is FlowMemberWork => item?.status === "waiting");
  if (!active.length) return null;
  return (
    <div className="flow-works">
      {active.map((item) => <WorkRow key={item.agentId} work={item} />)}
    </div>
  );
});


function WorkRow({ work }: { work: FlowMemberWork }) {
  const { t } = useLocale();
  const actions = useFlowActions();
  const [open, setOpen] = useState(false);
  const member = useFlowStore((s) => s.channels[actions.channelId]?.people[work.agentId]);
  const points = work.points ?? [];
  const status = t("flowStatusWaiting");
  const line = work.activity ? `${status} · ${work.activity}` : status;
  return (
    <div className="flow-work" data-status={work.status} role="status" style={hueStyle(member?.hue)}>
      
      <FlowAvatar member={member ?? { name: work.agentId, hue: 250 }} size="xs" state="waiting" still />
      <b>{member?.name ?? work.agentId}</b>
      <span className="x" title={work.activity}>{line}</span>
      {points.length > 0 && (
        <button type="button" className="n" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("flowPointsAll", { n: work.counts?.all ?? points.length })}
          {open ? <IconDown /> : <IconRight />}
        </button>
      )}
      {work.since && <time dateTime={work.since}>{clockOf(work.since)}</time>}
      {open && points.length > 0 && (
        <ol className="flow-work-log">
          {points.map((point) => (
            <li key={point.id} data-k={point.kind} data-s={point.state}>
              <span className="k" aria-label={t(FLOW_POINT_LABEL[point.kind])}><PointIcon kind={point.kind} /></span>
              <span className="x" title={point.text}>{point.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function QuoteOf({ threadId }: { threadId: string }) {
  const actions = useFlowActions();
  const title = useFlowStore((s) => s.channels[actions.channelId]?.threads[threadId]?.title);
  return title ? <span className="flow-quote">{title}</span> : null;
}





type MessageContent = Pick<FlowOutboxItem, "text" | "replyToThreadId" | "attachments">;

function MessageBubble({ text, replyToThreadId, attachments }: MessageContent) {
  return (
    <Magnetic className="flow-bubble-mag" strength={0.1} range={120} onlyOnHover style={{ display: "block" }}>
      <div className="flow-bubble">
        {replyToThreadId && <QuoteOf threadId={replyToThreadId} />}
        <FoldableText text={text} />
        {attachments?.length ? <FlowAttachments attachments={attachments} /> : null}
      </div>
    </Magnetic>
  );
}

function PendingMessage({ item }: { item: FlowOutboxItem }) {
  const { t } = useLocale();
  const retry = useStreamRetry();
  const discard = useStreamDiscard();
  return (
    <div className="flow-msg me" data-pending="">
      <MessageBubble {...item} />
      {item.status === "failed" ? (
        
        
        <div className="flow-rcpts">
          <button type="button" className="flow-rcpt bad" onClick={() => retry(item.clientMessageId)}>
            {t("flowSendFailedRetry")}
          </button>
          <button type="button" className="flow-rcpt bad" onClick={() => discard(item.clientMessageId)}>
            {t("flowSendFailedDiscard")}
          </button>
        </div>
      ) : (
        <span className="flow-rcpt pend" role="status" aria-label={t("flowSending")}><TypingDots /></span>
      )}
    </div>
  );
}

const RetryContext = createContext<(clientMessageId: string) => void>(() => {});
const useStreamRetry = () => useContext(RetryContext);
const DiscardContext = createContext<(clientMessageId: string) => void>(() => {});
const useStreamDiscard = () => useContext(DiscardContext);






export function AgentMessageBody({ text, detail }: Pick<Extract<FlowRowEvent, { type: "message.posted" }>["payload"], "text" | "detail">) {
  
  const fullBodyInDetail = detail && (
    text.endsWith("（全文见下方卡片）") ||
    (text === "回复在下方。" && detail.title === "详细回复") ||
    (text === "回复在下方，完整内容可在成员会话查看。" && detail.title === "回复节选")
  );
  const supplemental = detail?.body.trim() && !fullBodyInDetail ? detail : undefined;
  
  
  
  return (
    <div className="flow-bubble flow-bubble-reply">
      {renderAgentMarkdown(fullBodyInDetail ? detail.body : text)}
      {supplemental && (
        <>
          <p className="flow-bubble-detail-title">{supplemental.title}</p>
          {renderAgentMarkdown(supplemental.body)}
        </>
      )}
    </div>
  );
}


const renderAgentMarkdown = (content: string) => <FlowMarkdown className="feed-prose flow-md" content={content} />;

const AVATAR_EXIT_MS = 1100;

function AgentRow({
  event,
  cont,
  fresh,
  agentId: explicitAgentId,
}: {
  event: FlowRowEvent;
  cont: boolean;
  fresh?: boolean;
  agentId?: string;
}) {
  const actions = useFlowActions();
  const agentId = explicitAgentId ?? (event.actor.kind === "agent" ? event.actor.agentId : "");
  const member = useFlowStore((s) => s.channels[actions.channelId]?.people[agentId]);
  const [leaving, setLeaving] = useState(() => Boolean(fresh) && !cont);
  
  
  const attachLeaving = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !leaving) return undefined;
      if (
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        setLeaving(false);
        return undefined;
      }
      const timer = window.setTimeout(() => setLeaving(false), AVATAR_EXIT_MS);
      return () => window.clearTimeout(timer);
    },
    [leaving],
  );
  return (
    <div ref={attachLeaving} className={`flow-msg ag${cont ? " cont" : ""}${leaving ? " leaving" : ""}`} style={hueStyle(member?.hue)}>
      {leaving && <FlowAvatar member={member ?? { name: agentId, hue: 250 }} state="done" />}
      <div className="body">
        <div className="who">
          <b>{member?.name ?? agentId}</b>
          {member?.role && <em>{member.role}</em>}
          <time dateTime={event.at}>{clock(event.at)}</time>
        </div>
        {event.type === "message.posted" ? (
          <>
            <AgentMessageBody text={event.payload.text} detail={event.payload.detail} />
            {event.payload.attachments?.length ? <FlowAttachments attachments={event.payload.attachments} /> : null}
            {event.payload.visualization && (
              <Suspense fallback={null}>
                <InlineVisualization
                  visualization={{
                    ...event.payload.visualization,
                    id: `flow:${event.channelId}:${event.payload.messageId}`,
                  }}
                  defaultCollapsed={!fresh}
                />
              </Suspense>
            )}
          </>
        ) : event.type === "card.posted" ? (
          <FlowCardSlot cardId={event.payload.card.cardId} fallback={event.payload.card as FlowCard} />
        ) : null}
      </div>
    </div>
  );
}






function CardAgentRow({ event, cont, fresh }: { event: Extract<FlowRowEvent, { type: "card.posted" }>; cont: boolean; fresh?: boolean }) {
  const actions = useFlowActions();
  const agentId = useFlowStore((s) => {
    const threadId = event.payload.card.threadId;
    return threadId ? s.channels[actions.channelId]?.threads[threadId]?.ownerAgentId : undefined;
  });
  if (!agentId) return <SystemRow event={event} />;
  return <AgentRow event={event} cont={cont} fresh={fresh} agentId={agentId} />;
}

function SystemRow({ event }: { event: FlowRowEvent }) {
  const { t } = useLocale();
  const actions = useFlowActions();
  const agentId =
    event.type === "member.joined"
      ? event.payload.member.agentId
      : event.type === "member.left"
        ? event.payload.agentId
        : "";
  const member = useFlowStore((s) => (agentId ? s.channels[actions.channelId]?.people[agentId] : undefined));
  let text = "";
  if (event.type === "member.joined") text = t("flowMemberJoined", { name: event.payload.member.name, role: event.payload.member.role });
  else if (event.type === "member.left") text = t("flowMemberLeft", { name: member?.name ?? agentId });
  else if (event.type === "message.posted") text = event.payload.text;
  else if (event.type === "card.posted") return <FlowCardSlot cardId={event.payload.card.cardId} fallback={event.payload.card as FlowCard} />;
  return (
    <div className="flow-sys" style={hueStyle(member?.hue)}>
      {member && <FlowAvatar member={member} size="xs" />}
      <span>{event.actor.kind === "system" && event.type === "message.posted"
        ? renderSystemMessage(text)
        : text}</span>
    </div>
  );
}

function renderSystemMessage(text: string) {
  const match = /\[([^\]\n]+)\]\((\/memory\?backgroundProjectId=[^&\s)]+&proposalId=[^&\s)]+)\)/.exec(text);
  if (!match) return text;
  return (
    <>
      {text.slice(0, match.index)}
      <Link className="underline" to={match[2]}>{match[1]}</Link>
      {text.slice(match.index + match[0].length)}
    </>
  );
}

const Row = memo(function Row({ item, fresh }: { item: StreamItem; fresh: boolean }) {
  const { pop, send } = useFlowMotion();
  const outgoing = item.kind === "pending" || (item.kind === "event" && item.event.actor.kind === "user");
  let body: React.ReactNode = null;
  if (item.kind === "typing") body = <ThinkingBubble agentId={item.agentId} since={item.since} />;
  else if (item.kind === "peers") body = <PeerReceiptRow direction={item.direction} ids={item.peers} />;
  else if (item.kind === "pending") body = <PendingMessage item={item.item} />;
  else {
    const { event } = item;
    if (event.actor.kind === "user" && event.type === "message.posted") {
      body = (
        <div className="flow-msg me">
          <MessageBubble {...event.payload} />
          <WorkingStrip messageId={event.payload.messageId} />
        </div>
      );
    } else if (event.type === "card.posted" && event.actor.kind === "system") {
      body = <CardAgentRow event={event} cont={item.cont} fresh={fresh} />;
    } else if (event.actor.kind === "agent" && (event.type === "message.posted" || event.type === "card.posted")) {
      body = <AgentRow event={event} cont={item.cont} fresh={fresh} />;
    } else {
      body = <SystemRow event={event} />;
    }
  }
  return (
    <motion.div
      className={item.kind === "peers" ? "flow-item flow-item-peer" : "flow-item"}
      data-row-key={item.key}
      data-thread={threadOfItem(item)}
      initial={fresh ? (outgoing ? FLOW_SEND_IN : FLOW_ENTER) : false}
      animate={FLOW_REST}
      transition={outgoing ? send : pop}
    >
      {"day" in item && item.day && <DayDivider at={item.day} />}
      {body}
    </motion.div>
  );
});

function threadOfItem(item: StreamItem): string | undefined {
  if (item.kind !== "event" || item.event.type !== "card.posted") return undefined;
  return item.event.payload.card.threadId;
}

export function ChatStream({
  channelId,
  loadOlder,
  onRetry,
  onDiscard,
  onSeen,
  onTailTrimmed,
  ref,
}: {
  channelId: string;
  loadOlder: () => Promise<boolean>;
  onRetry: (clientMessageId: string) => void;
  
  onDiscard: (clientMessageId: string) => void;
  onSeen?: (seq: number) => void;
  
  onTailTrimmed?: () => void;
  ref?: Ref<ChatStreamHandle>;
}) {
  const { t } = useLocale();
  const window = useFlowStore(useShallow(s => channelThinking(s.channels[channelId]).window));
  const peerReceipts = useFlowStore(s => s.channels[channelId]?.peerReceipts);
  const owner = useFlowStore(s => s.channels[channelId]?.members[0]?.agentId);
  const hasMore = useFlowStore(s => Boolean(s.channels[channelId]?.hasMore || s.channels[channelId]?.peerCursor));
  const tailTrimmed = useFlowStore((s) => s.channels[channelId]?.tailTrimmed ?? false);
  const outbox = useFlowStore((s) => s.outbox);
  const pending = useMemo(
    () => Object.values(outbox).filter((i) => i.channelId === channelId).sort((a, b) => a.createdAt - b.createdAt),
    [outbox, channelId],
  );
  const thinkers = useFlowStore(s => channelThinking(s.channels[channelId]).thinkers);
  const items = useMemo(() => buildStreamItems(window, pending, thinkers, peerReceipts, owner, channelId), [window, pending, thinkers, peerReceipts, owner, channelId]);

  
  const mountMax = useRef<number | null>(null);
  const tailSeq = window.length ? window[window.length - 1].seq : 0;
  if (mountMax.current === null && window.length) mountMax.current = tailSeq;
  const isFresh = (item: StreamItem) =>
    item.kind !== "event" || item.event.seq > (mountMax.current ?? tailSeq);

  const scrollRef = useRef<HTMLDivElement>(null);
  const handle = useRef<VirtualizerHandle>(null);
  const stick = useRef(true);
  const lastTop = useRef(0);
  const [jump, setJump] = useState(false);

  
  
  
  const firstKey = items[0]?.key;
  const lastKey = items[items.length - 1]?.key;
  const prevFirst = useRef(firstKey);
  const shift = prevFirst.current !== undefined && firstKey !== prevFirst.current && items.some((i) => i.key === prevFirst.current);

  const toEnd = useCallback((smooth = false) => {
    const el = scrollRef.current;
    const api = handle.current;
    if (!el) return;
    if (api) api.scrollTo(api.scrollSize);
    else el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  
  
  const follow = useMemo(
    () => createFrameCoalescer(() => {
      if (stick.current) toEnd();
    }),
    [toEnd],
  );

  const toBottom = useCallback(() => {
    stick.current = true;
    setJump(false);
    follow.cancel();
    toEnd(true);
  }, [toEnd, follow]);

  const lane = useRef<HTMLDivElement | null>(null);
  const lastTail = useRef<string | undefined>(undefined);

  
  
  
  const onContentChange = useCallback(() => {
    const node = lane.current;
    const tail = node?.dataset.tailKey;
    const grew = tail !== lastTail.current;
    lastTail.current = tail;
    if (stick.current) follow.schedule();
    else if (grew && node && !node.hasAttribute("data-shift")) setJump(true);
  }, [follow]);

  const currentSeq = useCallback(() => useFlowStore.getState().channels[channelId]?.lastSeq ?? 0, [channelId]);

  const attachLane = useCallback((node: HTMLDivElement | null) => {
    prevFirst.current = firstKey;
    lane.current = node;
    const detachResize = observeResize(node, onContentChange);
    return () => {
      detachResize?.();
      follow.cancel();
      if (lane.current === node) lane.current = null;
    };
  }, [firstKey, follow, onContentChange]);

  
  
  const attachSeen = useCallback((node: HTMLDivElement | null) => {
    if (!node || !onSeen) return;
    let seen = 0;
    const report = () => {
      const seq = currentSeq();
      if (stick.current && seq > seen) {
        seen = seq;
        onSeen(seq);
      }
    };
    const unsubscribe = useFlowStore.subscribe(report);
    report();
    return unsubscribe;
  }, [currentSeq, onSeen]);

  const paging = useRef(false);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const atEnd = el.scrollHeight - top - el.clientHeight < PIN_SLACK;
    if (atEnd && tailTrimmed) {
      onTailTrimmed?.();
    } else if (atEnd) {
      if (!stick.current) {
        stick.current = true;
        setJump(false);
        const seq = currentSeq();
        if (seq) onSeen?.(seq);
      }
    } else if (top < lastTop.current - 2) stick.current = false;
    lastTop.current = top;
    if (top < PAGE_TRIGGER && hasMore && !paging.current) {
      paging.current = true;
      void loadOlder().finally(() => {
        paging.current = false;
      });
    }
  };

  useImperativeHandle(ref, () => ({ toBottom }), [toBottom]);

  const render = (item: StreamItem) => <Row key={item.key} item={item} fresh={isFresh(item)} />;

  return (
    <RetryContext.Provider value={onRetry}>
    <DiscardContext.Provider value={onDiscard}>
    <div ref={attachSeen} className="flow-stream-wrap">
      <div ref={scrollRef} className="flow-stream" onScroll={onScroll} role="log" aria-live="polite" aria-label={t("flowStreamLabel")}>
        <div className="flow-lane-pad" />
        <div ref={attachLane} className="flow-lane" data-tail-key={lastKey} data-shift={shift ? "" : undefined}>
          <Virtualizer ref={handle} scrollRef={scrollRef} data={items} shift={shift} bufferSize={600} onResize={onContentChange}>
            {(item: StreamItem) => render(item)}
          </Virtualizer>
        </div>
      </div>
      {jump && (
        <button type="button" className="flow-jump" onClick={toBottom}>
          {t("flowNewMessages")}
        </button>
      )}
    </div>
    </DiscardContext.Provider>
    </RetryContext.Provider>
  );
}
