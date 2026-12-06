
import type { FlowCard, FlowEvent, FlowSnapshot } from "../flow-types";

export const AT = "2026-11-12T03:00:00.000Z";
export const user = { kind: "user" } as const;
export const agent = { kind: "agent", agentId: "che" } as const;

export function msg(seq: number, text = `m${seq}`, extra: Record<string, unknown> = {}): FlowEvent {
  return { seq, channelId: "c1", type: "message.posted", at: AT, actor: user, payload: { messageId: `msg-${seq}`, text, ...extra } } as FlowEvent;
}

export function progressCard(revision = 0, state: FlowCard["state"] = "open"): FlowCard {
  return { cardId: "card-1", kind: "progress", threadId: "t1", revision, state, data: { title: "修复铃铛" } };
}

export function snapshot(events: FlowEvent[], over: Partial<FlowSnapshot> = {}): FlowSnapshot {
  const headSeq = events.length ? events[events.length - 1].seq : 0;
  return {
    channel: { id: "c1", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 5, headSeq, createdAt: AT },
    members: [{ agentId: "che", name: "阿澈", role: "前端", hue: 262, joinedSeq: 0 }],
    threads: [],
    cards: [],
    events,
    headSeq,
    live: [],
    readSeq: 0,
    ...over,
  };
}
