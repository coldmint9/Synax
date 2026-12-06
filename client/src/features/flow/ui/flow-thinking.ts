import { flowCardBelongsInThread } from "../../../../../packages/contracts/flow";
import type { FlowChannelState, FlowMemberWork, FlowRouteReceipt, FlowRowEvent, FlowThread } from "../data/flow-types";





export interface FlowThinker {
  agentId: string;
  
  since?: string;
}

function stamp(iso: string | undefined): number {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(at) ? 0 : at;
}








export function isFlowNarration(row: FlowRowEvent): boolean {
  return row.type === "message.posted" && Boolean(row.payload.narration);
}






function lastReplies(window: readonly FlowRowEvent[]): Map<string, number> {
  const last = new Map<string, number>();
  for (const row of window) {
    if (row.actor.kind !== "agent") continue;
    if (row.type !== "message.posted" && row.type !== "card.posted") continue;
    if (isFlowNarration(row)) continue;
    const at = stamp(row.at);
    const prior = last.get(row.actor.agentId);
    if (prior === undefined || at > prior) last.set(row.actor.agentId, at);
  }
  return last;
}












export function pendingThinkers(input: {
  window: readonly FlowRowEvent[];
  work: Record<string, FlowMemberWork>;
  typing?: Record<string, true>;
  receipts?: Record<string, readonly FlowRouteReceipt[]>;
  
  settled?: Record<string, number>;
}): FlowThinker[] {
  const replies = lastReplies(input.window);
  const thinkers = new Map<string, FlowThinker>();
  for (const item of Object.values(input.work)) {
    if (item.status !== "working") continue;
    const since = stamp(item.since);
    if (since > 0 && (replies.get(item.agentId) ?? 0) >= since) continue;
    thinkers.set(item.agentId, { agentId: item.agentId, ...(item.since ? { since: item.since } : {}) });
  }
  for (const agentId of Object.keys(input.typing ?? {})) {
    if (!thinkers.has(agentId)) thinkers.set(agentId, { agentId });
  }
  
  
  const lastUser = [...input.window].reverse().find((row) => row.actor.kind === "user" && row.type === "message.posted");
  if (lastUser && lastUser.type === "message.posted") {
    const at = stamp(lastUser.at);
    for (const receipt of input.receipts?.[lastUser.payload.messageId] ?? []) {
      
      if (receipt.action === "control") continue;
      const agentId = receipt.agentId;
      if (!agentId || thinkers.has(agentId)) continue;
      if ((replies.get(agentId) ?? 0) >= at) continue;
      
      
      if ((input.settled?.[agentId] ?? 0) >= lastUser.seq) continue;
      if (input.work[agentId]?.status === "waiting") continue;
      const since = input.work[agentId]?.since ?? lastUser.at;
      thinkers.set(agentId, { agentId, ...(since ? { since } : {}) });
    }
  }
  return [...thinkers.values()].sort(
    (a, b) => stamp(a.since) - stamp(b.since) || a.agentId.localeCompare(b.agentId),
  );
}


function oneLine(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}






export function runningThreadTitle(
  threads: Record<string, Pick<FlowThread, "ownerAgentId" | "status" | "title" | "updatedAt">> | undefined,
  agentId: string,
): string | undefined {
  let best: { title: string; at: number } | undefined;
  for (const thread of Object.values(threads ?? {})) {
    if (thread.ownerAgentId !== agentId || thread.status !== "running") continue;
    const title = oneLine(thread.title);
    if (!title) continue;
    const at = stamp(thread.updatedAt);
    if (!best || at > best.at) best = { title, at };
  }
  return best?.title;
}





export function pickThinkingSummary(input: {
  activity?: string;
  threadTitle?: string;
  fallback: string;
}): string {
  const activity = oneLine(input.activity);
  return (isInternalActivity(activity) ? "" : activity) || oneLine(input.threadTitle) || oneLine(input.fallback);
}


function isInternalActivity(activity: string): boolean {
  return /^skill[._]load(?:\s|$)/i.test(activity);
}

const noThinking = { window: [] as FlowRowEvent[], thinkers: [] as FlowThinker[] };
const thinkingCache = new WeakMap<FlowChannelState, typeof noThinking>();

function visibleFlowWindow(channel: FlowChannelState): FlowRowEvent[] {
  const visible = (event: FlowRowEvent) => event.type !== "card.posted" ||
    !flowCardBelongsInThread(event.payload.card, event.payload.card.threadId ? channel.threads[event.payload.card.threadId] : undefined);
  const own = channel.window.filter(visible);
  const projected = channel.projectedWindow?.filter(visible);
  return projected?.length ? [...own, ...projected].sort((a, b) => a.at.localeCompare(b.at) || a.seq - b.seq) : own;
}


export function channelThinking(channel?: FlowChannelState) {
  if (!channel) return noThinking;
  const cached = thinkingCache.get(channel);
  if (cached) return cached;
  const window = visibleFlowWindow(channel);
  const thinkers = pendingThinkers({ window, work: channel.memberWork,
    typing: channel.typing, receipts: channel.receipts, settled: channel.settled });
  const result = { window, thinkers: thinkers.length ? thinkers : noThinking.thinkers };
  thinkingCache.set(channel, result);
  return result;
}
