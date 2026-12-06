









import type { FlowEvent, FlowMember } from "../../../../packages/contracts/flow.js";
import { clipLine, eventLine } from "./channel-event-line.js";


export const FLOW_CHANNEL_DIGEST_KEY = "summary";

export const FLOW_DIGEST_KEEP_RECENT_MESSAGES = 20;

export const FLOW_DIGEST_FOLD_MESSAGES = 40;
export const FLOW_DIGEST_FOLD_CHARS = 8_000;

export const FLOW_DIGEST_FOLD_MAX_EVENTS = 200;

export const FLOW_DIGEST_MAX_ITEMS = 8;
export const FLOW_DIGEST_MAX_ITEM_CHARS = 120;
export const FLOW_DIGEST_MAX_CHARS = 1_500;

export interface FlowChannelDigestItems {
  
  decisions: string[];
  
  conventions: string[];
  
  openQuestions: string[];
  
  context: string[];
}

export interface FlowChannelDigest {
  version: 1;
  
  throughSeq: number;
  
  text: string;
  items: FlowChannelDigestItems;
  source: "model" | "extract";
  at: string;
}

const CATEGORIES: ReadonlyArray<{ key: keyof FlowChannelDigestItems; label: string }> = [
  { key: "decisions", label: "已定的事" },
  { key: "conventions", label: "约定" },
  { key: "openQuestions", label: "待决问题" },
  { key: "context", label: "背景" },
];

export function emptyDigestItems(): FlowChannelDigestItems {
  return { decisions: [], conventions: [], openQuestions: [], context: [] };
}


export function readChannelDigest(value: unknown): FlowChannelDigest | null {
  const v = value as Partial<FlowChannelDigest> | null | undefined;
  if (!v || v.version !== 1 || typeof v.throughSeq !== "number" || typeof v.text !== "string" || !v.items) return null;
  return v as FlowChannelDigest;
}








export function clearedDigest(at: string): FlowChannelDigest {
  return { version: 1, throughSeq: 0, text: "", items: emptyDigestItems(), source: "extract", at };
}






export function digestBoundary(tail: readonly FlowEvent[], keep: number = FLOW_DIGEST_KEEP_RECENT_MESSAGES): number {
  let seen = 0;
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    if (tail[i]!.type !== "message.posted") continue;
    seen += 1;
    if (seen === keep) return tail[i]!.seq;
  }
  return tail[0]?.seq ?? 0;
}

export interface FlowFoldWindow {
  
  throughSeq: number;
  
  lines: string[];
  
  events: FlowEvent[];
}







export function selectFoldWindow(
  candidates: readonly FlowEvent[],
  members: readonly FlowMember[],
  limits: { messages?: number; chars?: number; maxEvents?: number } = {},
): FlowFoldWindow | null {
  const maxEvents = limits.maxEvents ?? FLOW_DIGEST_FOLD_MAX_EVENTS;
  const events = candidates.slice(0, maxEvents);
  if (!events.length) return null;
  const lines = events.map((event) => eventLine(event, members)).filter((line): line is string => line !== null);
  const messages = events.filter((event) => event.type === "message.posted").length;
  const chars = lines.reduce((sum, line) => sum + line.length, 0);
  const due = candidates.length >= maxEvents
    || messages >= (limits.messages ?? FLOW_DIGEST_FOLD_MESSAGES)
    || chars >= (limits.chars ?? FLOW_DIGEST_FOLD_CHARS);
  return due ? { throughSeq: events[events.length - 1]!.seq, lines, events } : null;
}






export function renderDigest(raw: FlowChannelDigestItems): { items: FlowChannelDigestItems; text: string } {
  const items = emptyDigestItems();
  for (const { key } of CATEGORIES) {
    const clean = (raw[key] ?? []).map((item) => clipLine(String(item), FLOW_DIGEST_MAX_ITEM_CHARS)).filter(Boolean);
    items[key] = [...new Set(clean)].slice(-FLOW_DIGEST_MAX_ITEMS);
  }
  let text = digestText(items);
  while (text.length > FLOW_DIGEST_MAX_CHARS) {
    const fullest = CATEGORIES.reduce((a, b) => (items[b.key].length > items[a.key].length ? b : a));
    items[fullest.key] = items[fullest.key].slice(1);
    text = digestText(items);
  }
  return { items, text };
}

function digestText(items: FlowChannelDigestItems): string {
  return CATEGORIES.filter(({ key }) => items[key].length)
    .map(({ key, label }) => `${label}：\n${items[key].map((item) => `- ${item}`).join("\n")}`)
    .join("\n");
}


function firstSentence(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const end = line.search(/[。！？!?]/);
  return end >= 0 ? line.slice(0, end + 1) : line;
}






export function extractDigest(previous: FlowChannelDigestItems | null, events: readonly FlowEvent[]): FlowChannelDigestItems {
  const items = previous ? structuredClone(previous) : emptyDigestItems();
  for (const event of events) {
    if (event.type === "message.posted" && event.actor.kind === "user") {
      const ask = firstSentence(event.payload.text);
      if (ask) items.context.push(`用户：${ask}`);
    } else if (event.type === "thread.updated" && event.payload.thread.status === "completed") {
      const thread = event.payload.thread;
      items.decisions.push(`已完成：${thread.brief || thread.title}`);
    }
  }
  return items;
}
