





import { memberDeliveryKey } from "./flow-types";
import {
  FLOW_ROW_EVENT_TYPES,
  FLOW_WINDOW_MAX,
  type FlowCard,
  type FlowChannelState,
  type FlowEvent,
  type FlowEventsPage,
  type FlowLiveCard,
  type FlowLiveEvent,
  type FlowMember,
  type FlowMemberWork,
  type FlowRouteReceipt,
  type FlowRowEvent,
  type FlowSnapshot,
  type FlowThread,
} from "./flow-types";

export function emptyChannelState(channelId: string): FlowChannelState {
  return {
    channelId,
    channel: null,
    members: [],
    people: {},
    window: [],
    projectedWindow: [],
    peerReceipts: [],
    lastSeq: 0,
    hasMore: false,
    historyCursor: 0,
    tailTrimmed: false,
    cards: {},
    threads: {},
    receipts: {},
    delivered: {},
    clientIds: {},
    liveCards: {},
    memberWork: {},
    settled: {},
    typing: {},
    busy: {},
    readSeq: 0,
  };
}

const byId = <T, K extends string>(items: readonly T[], key: (item: T) => K): Record<K, T> => {
  const out = {} as Record<K, T>;
  for (const item of items) out[key(item)] = item;
  return out;
};


export function applySnapshot(snapshot: FlowSnapshot): FlowChannelState {
  const base: FlowChannelState = {
    ...emptyChannelState(snapshot.channel.id),
    channel: snapshot.channel,
    members: snapshot.members,
    people: byId(snapshot.members, (m) => m.agentId),
    cards: byId(snapshot.cards, (c) => c.cardId),
    threads: byId(snapshot.threads, (t) => t.id),
    readSeq: snapshot.readSeq,
  };
  const ordered = [...snapshot.events].sort((a, b) => a.seq - b.seq);
  let state = base;
  for (const event of ordered) state = reduceEvent(state, event);
  const projectedWindow = [...(snapshot.projectedEvents ?? [])]
    .filter((event): event is FlowRowEvent => FLOW_ROW_EVENT_TYPES.has(event.type))
    .sort((a, b) => a.at.localeCompare(b.at) || a.seq - b.seq);
  state = {
    ...state,
    projectedWindow,
    lastSeq: Math.max(snapshot.headSeq, state.lastSeq),
    hasMore: ordered.length > 0 ? ordered[0].seq > 1 : snapshot.headSeq > 0,
    historyCursor: ordered.length > 0 ? ordered[0].seq : snapshot.headSeq + 1,
  };
  return applyLive(state, snapshot.live);
}

export interface ApplyEventsResult {
  state: FlowChannelState;
  
  gap: boolean;
  
  applied: number;
}






export function applyEvents(state: FlowChannelState, events: readonly FlowEvent[]): ApplyEventsResult {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  let next = state;
  let applied = 0;
  for (const event of ordered) {
    if (event.seq <= next.lastSeq) continue;
    if (event.seq !== next.lastSeq + 1) return { state: next, gap: true, applied };
    next = { ...reduceEvent(next, event), lastSeq: event.seq };
    applied++;
  }
  return { state: next, gap: false, applied };
}

function acceptsRevision(current: { revision: number } | undefined, incoming: { revision: number }): boolean {
  return !current || incoming.revision >= current.revision;
}

function appendRow(state: FlowChannelState, row: FlowRowEvent): FlowChannelState {
  
  if (state.tailTrimmed) return state;
  if (state.window.some((r) => r.seq === row.seq)) return state;
  let window = [...state.window, row];
  let hasMore = state.hasMore;
  let historyCursor = state.historyCursor;
  if (window.length > FLOW_WINDOW_MAX) {
    window = window.slice(window.length - FLOW_WINDOW_MAX);
    hasMore = true;
    
    historyCursor = Math.max(historyCursor, window[0].seq);
  }
  return { ...state, window, hasMore, historyCursor };
}

function clearTyping(state: FlowChannelState, event: FlowEvent): FlowChannelState {
  if (event.actor.kind !== "agent" || !state.typing[event.actor.agentId]) return state;
  const typing = { ...state.typing };
  delete typing[event.actor.agentId];
  return { ...state, typing };
}


export function reduceEvent(state: FlowChannelState, event: FlowEvent): FlowChannelState {
  switch (event.type) {
    case "message.posted": {
      let next = appendRow(state, event);
      const { clientMessageId, messageId } = event.payload;
      if (clientMessageId) next = { ...next, clientIds: { ...next.clientIds, [clientMessageId]: messageId } };
      return clearTyping(next, event);
    }
    case "card.posted":
      return clearTyping(appendRow(applyCard(state, event.payload.card), event), event);
    case "card.updated":
      return applyCard(state, event.payload.card);
    case "thread.created":
    case "thread.updated":
      return applyThread(state, event.payload.thread);
    case "route.decided": {
      const { messageIds, label, action, threadId, agentId, deliveryTarget } = event.payload;
      const receipts = { ...state.receipts };
      const receipt = { label, action, threadId, agentId, deliveryTarget };
      const same = (r: FlowRouteReceipt) => r.label === label && r.threadId === threadId && r.agentId === agentId;
      for (const id of messageIds) {
        const prior = receipts[id] ?? [];
        if (!prior.some(same)) receipts[id] = [...prior, receipt];
      }
      return { ...state, receipts };
    }
    case "delivery.accepted": {
      const target = event.payload.agentId === undefined ? `thread:${event.payload.threadId}` : memberDeliveryKey(event.payload.agentId, event.payload.forThreadId);
      const delivered = { ...state.delivered };
      for (const id of event.payload.messageIds) {
        const prior = delivered[id] ?? [];
        if (!prior.includes(target)) delivered[id] = [...prior, target];
      }
      return { ...state, delivered };
    }
    case "member.joined": {
      const member: FlowMember = event.payload.member;
      const members = [...state.members.filter((m) => m.agentId !== member.agentId), member];
      return appendRow({ ...state, members, people: { ...state.people, [member.agentId]: member } }, event);
    }
    case "member.updated": {
      
      
      
      
      const member: FlowMember = event.payload.member;
      const members = state.members.some((m) => m.agentId === member.agentId)
        ? state.members.map((m) => (m.agentId === member.agentId ? member : m))
        : [...state.members, member];
      return { ...state, members, people: { ...state.people, [member.agentId]: member } };
    }
    case "member.left": {
      const members = state.members.filter((m) => m.agentId !== event.payload.agentId);
      return appendRow({ ...state, members }, event);
    }
    default:
      
      return state;
  }
}


function liveCardKey(card: FlowLiveCard): string {
  return JSON.stringify([card.percent ?? null, card.activity ?? null, card.points?.map((p) => [p.id, p.state, p.text]) ?? null, card.counts ?? null]);
}

function memberWorkKey(work: FlowMemberWork): string {
  return JSON.stringify([
    work.sessionId, work.status, work.since ?? null, work.stage ?? null, work.activity ?? null,
    work.points?.map((p) => [p.id, p.state, p.text]) ?? null, work.counts ?? null,
  ]);
}

export function applyLive(state: FlowChannelState, events: readonly FlowLiveEvent[]): FlowChannelState {
  if (!events.length) return state;
  let liveCards = state.liveCards;
  let memberWork = state.memberWork;
  let memberSchedules = state.memberSchedules;
  let threads = state.threads;
  let settled = state.settled;
  let typing = state.typing;
  let busy = state.busy;
  for (const event of events) {
    if (event.type === "live.card") {
      const prev = liveCards[event.cardId];
      const next = { percent: event.percent, activity: event.activity, points: event.points, counts: event.counts };
      if (prev && liveCardKey(prev) === liveCardKey(next)) continue;
      if (liveCards === state.liveCards) liveCards = { ...liveCards };
      liveCards[event.cardId] = next;
    } else if (event.type === "live.member-pool") {
      threads = Object.fromEntries(Object.entries(threads).filter(([, thread]) => thread.channelId === state.channelId));
      for (const thread of event.threads) threads[thread.id] = thread;
      memberSchedules = Object.fromEntries(event.schedules.map((source) => [source.sourceChannelId, source]));
    } else if (event.type === "live.pool-item") {
      if (event.thread && !acceptsRevision(threads[event.threadId], event.thread)) continue;
      if (threads === state.threads) threads = { ...threads };
      if (event.thread) threads[event.threadId] = event.thread;
      else delete threads[event.threadId];
    } else if (event.type === "live.schedules") {
      const previous = memberSchedules?.[event.sourceChannelId];
      if (previous && previous.revision >= event.revision) continue;
      memberSchedules = { ...memberSchedules, [event.sourceChannelId]: event };
    } else if (event.type === "live.work") {
      const prev = memberWork[event.agentId];
      
      
      
      if (event.status === "idle") {
        const at = state.lastSeq;
        const unchanged = settled[event.agentId] === at;
        if (!prev && unchanged) continue;
        if (prev) {
          if (memberWork === state.memberWork) memberWork = { ...memberWork };
          delete memberWork[event.agentId];
        }
        if (!unchanged) {
          if (settled === state.settled) settled = { ...settled };
          settled[event.agentId] = at;
        }
        continue;
      }
      const next: FlowMemberWork = {
        agentId: event.agentId,
        sessionId: event.sessionId,
        status: event.status,
        ...(event.stage ? { stage: event.stage } : {}),
        ...(event.activity ? { activity: event.activity } : {}),
        ...(event.points?.length ? { points: event.points } : {}),
        ...(event.counts ? { counts: event.counts } : {}),
        ...(event.since ? { since: event.since } : {}),
      };
      if (prev && memberWorkKey(prev) === memberWorkKey(next)) continue;
      if (memberWork === state.memberWork) memberWork = { ...memberWork };
      memberWork[event.agentId] = next;
    } else if (event.type === "live.typing") {
      if (Boolean(typing[event.agentId]) === event.typing) continue;
      if (typing === state.typing) typing = { ...typing };
      if (event.typing) typing[event.agentId] = true;
      else delete typing[event.agentId];
    } else if (event.type === "live.presence") {
      if (Boolean(busy[event.agentId]) === event.busy) continue;
      if (busy === state.busy) busy = { ...busy };
      if (event.busy) busy[event.agentId] = true;
      else delete busy[event.agentId];
    }
  }
  if (
    liveCards === state.liveCards && memberWork === state.memberWork && settled === state.settled
    && threads === state.threads && memberSchedules === state.memberSchedules && typing === state.typing && busy === state.busy
  ) return state;
  return { ...state, liveCards, threads, memberWork, memberSchedules, settled, typing, busy };
}







export function prependHistory(state: FlowChannelState, page: FlowEventsPage): FlowChannelState {
  const oldest = state.historyCursor || (state.window[0]?.seq ?? state.lastSeq + 1);
  let historyCursor = oldest;
  const rows: FlowRowEvent[] = [];
  let cards = state.cards;
  
  const backfilled: Record<string, FlowMember> = {};
  for (const event of [...page.events].sort((a, b) => a.seq - b.seq)) {
    if (event.seq >= oldest) continue;
    historyCursor = Math.min(historyCursor, event.seq);
    if (event.type === "route.decided" || event.type === "delivery.accepted") {
      state = reduceEvent(state, event);
      continue;
    }
    if (!FLOW_ROW_EVENT_TYPES.has(event.type)) {
      if (event.type === "member.updated") {
        
        
        
        const seen = event.payload.member;
        if (!state.people[seen.agentId]) backfilled[seen.agentId] = seen;
      }
      continue;
    }
    rows.push(event as FlowRowEvent);
    if (event.type === "card.posted" && !cards[event.payload.card.cardId]) {
      if (cards === state.cards) cards = { ...cards };
      cards[event.payload.card.cardId] = event.payload.card;
    }
    if (event.type === "member.joined") {
      const seen = event.payload.member;
      if (!state.people[seen.agentId]) backfilled[seen.agentId] = seen;
    }
  }
  let window = [...rows, ...state.window];
  let tailTrimmed = state.tailTrimmed;
  if (window.length > FLOW_WINDOW_MAX) {
    window = window.slice(0, FLOW_WINDOW_MAX);
    tailTrimmed = true;
  }
  
  const hasMore = page.hasMore && historyCursor < oldest;
  const people = Object.keys(backfilled).length ? { ...state.people, ...backfilled } : state.people;
  return { ...state, window, cards, people, hasMore, historyCursor, tailTrimmed };
}


export function applyThread(state: FlowChannelState, thread: FlowThread): FlowChannelState {
  if (!acceptsRevision(state.threads[thread.id], thread)) return state;
  return { ...state, threads: { ...state.threads, [thread.id]: thread } };
}


export function applyCard(state: FlowChannelState, card: FlowCard): FlowChannelState {
  if (!acceptsRevision(state.cards[card.cardId], card)) return state;
  return { ...state, cards: { ...state.cards, [card.cardId]: card } };
}
