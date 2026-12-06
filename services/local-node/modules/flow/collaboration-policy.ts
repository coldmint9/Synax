



















export function messageHop(payload: { hop?: number }): number {
  const hop = payload.hop;
  return typeof hop === "number" && Number.isFinite(hop) && hop > 0 ? Math.floor(hop) : 0;
}


export function hopOfEntries(entries: ReadonlyArray<{ hop?: number }>): number {
  let hop = 0;
  for (const entry of entries) hop = Math.max(hop, messageHop(entry));
  return hop;
}


export function nextAgentHop(batchHop: number): number {
  return (Number.isFinite(batchHop) && batchHop > 0 ? Math.floor(batchHop) : 0) + 1;
}






export function hopOverCap(hop: number, cap: number): boolean {
  return messageHop({ hop }) > Math.max(1, Math.floor(cap));
}


export function correlationOfEntries(entries: ReadonlyArray<{ correlationId?: string }>): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const id = entries[i]?.correlationId;
    if (typeof id === "string" && id) return id;
  }
  return undefined;
}












export type FlowWakeDriver = "user" | "thread";

export function wakeDriver(input: {
  batch: ReadonlyArray<{ kind: string }>;
  thread: { status: string; closedAt?: string } | null;
}): FlowWakeDriver | null {
  if (input.thread) return input.thread.status === "completed" || input.thread.closedAt ? null : "thread";
  return input.batch.some((e) => e.kind === "user_message") ? "user" : null;
}






export function isEmptyWakeBack(input: {
  batch: ReadonlyArray<{ kind: string; fromAgentId?: string }>;
  to: string;
  hasEvidence: boolean;
}): boolean {
  if (input.hasEvidence) return false;
  return input.batch.some((e) => (e.kind === "mention" || e.kind === "peer_inform") && e.fromAgentId === input.to);
}

export interface FlowProactiveBudgetOptions {
  
  windowMs?: number;
  now?: () => number;
}

interface BudgetWindow {
  start: number;
  count: number;
}








export class FlowProactiveBudget {
  private readonly windows = new Map<string, BudgetWindow>();
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(options: FlowProactiveBudgetOptions = {}) {
    this.windowMs = options.windowMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  
  take(key: string, limit: number): boolean {
    const perWindow = Math.max(1, Math.floor(limit));
    const now = this.now();
    const window = this.windows.get(key);
    if (!window || now - window.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 });
      return true;
    }
    if (window.count < perWindow) {
      window.count += 1;
      return true;
    }
    return false;
  }

  
  retryInMs(key: string): number {
    const window = this.windows.get(key);
    if (!window) return 0;
    return Math.max(0, window.start + this.windowMs - this.now());
  }

  
  reset(key?: string): void {
    if (key === undefined) this.windows.clear();
    else this.windows.delete(key);
  }
}












export const FLOW_RELAY_ROUNDS = [2, 60] as const;

export const FLOW_RELAY_IDLE_MS = 10 * 60_000;

export interface FlowRelayChain {
  chainId: string;
  
  rounds: number;
  
  round: number;
  
  holder: string;
  state: "open" | "done" | "stopped";
  startedBy: string;
  
  lastMessageId: string;
  updatedAt: string;
}

export type FlowRelayStep =
  | { kind: "none" }
  
  | { kind: "pass"; round: number; rounds: number; start: boolean }
  
  | { kind: "end"; round: number; rounds: number; state: "done" | "stopped" }
  | { kind: "refuse"; reason: string };


export function liveRelay(chains: readonly FlowRelayChain[], nowMs: number): FlowRelayChain | null {
  for (let i = chains.length - 1; i >= 0; i -= 1) {
    const chain = chains[i]!;
    if (chain.state === "open" && nowMs - Date.parse(chain.updatedAt) < FLOW_RELAY_IDLE_MS) return chain;
  }
  return null;
}






export function relayStep(input: {
  live: FlowRelayChain | null;
  holding: boolean;
  to?: string;
  rounds?: number;
  stop?: boolean;
}): FlowRelayStep {
  const { live } = input;
  if (live && input.holding) {
    const round = live.round + 1;
    if (input.stop) return { kind: "end", round, rounds: live.rounds, state: "stopped" };
    if (round >= live.rounds) return { kind: "end", round, rounds: live.rounds, state: "done" };
    if (!input.to) return { kind: "refuse", reason: `接力 ${round}/${live.rounds}：relay.to 写下一位；要中止写 relay.stop。` };
    return { kind: "pass", round, rounds: live.rounds, start: false };
  }
  if (input.to === undefined && input.rounds === undefined && !input.stop) return { kind: "none" };
  if (live) return { kind: "refuse", reason: `群里已有接力在进行（${live.round}/${live.rounds}），不用再起一条；轮到你时会叫你。` };
  if (input.rounds === undefined) return { kind: "refuse", reason: "起接力要写 relay.rounds：总共几棒（含你这一棒）。" };
  const [min, max] = FLOW_RELAY_ROUNDS;
  if (!Number.isInteger(input.rounds) || input.rounds < min || input.rounds > max)
    return { kind: "refuse", reason: `relay.rounds 要在 ${min}–${max} 之间。` };
  if (!input.to) return { kind: "refuse", reason: "起接力要写 relay.to：下一位是谁。" };
  return { kind: "pass", round: 1, rounds: input.rounds, start: true };
}
