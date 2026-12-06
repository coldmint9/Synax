












import { FLOW_DEFAULT_CONCURRENCY } from "../../../../packages/contracts/flow.js";
import type { FlowSessionState } from "./thread-status-policy.js";


export const FLOW_DEFAULT_MAX_CONCURRENT_RUNS = FLOW_DEFAULT_CONCURRENCY;

export const FLOW_MAX_RUNS_ENV = "SYNAX_FLOW_MAX_RUNS";

export const FLOW_RUN_LIMIT_TTL_MS = 5_000;

const OCCUPYING: ReadonlySet<string> = new Set(["queued", "running", "stopping"]);

export function occupiesRunSlot(state: FlowSessionState): boolean {
  return state !== null && OCCUPYING.has(state);
}

export function countRunSlots(states: Iterable<FlowSessionState>): number {
  let n = 0;
  for (const state of states) if (occupiesRunSlot(state)) n += 1;
  return n;
}


export interface FlowRunSlot {
  
  channelId: string | null;
  state: FlowSessionState;
}





export function resolveRunCeiling(explicit?: number, env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = explicit ?? Number.parseInt(env[FLOW_MAX_RUNS_ENV] ?? "", 10);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : null;
}

export interface FlowRunGateState {
  
  active: number;
  
  limit: number;
  
  full: boolean;
  
  ceiling?: number;
}

export interface FlowRunGateOptions {
  
  limitFor: (channelId: string) => Promise<number>;
  
  ceiling?: number | null;
  
  limitTtlMs?: number;
  now?: () => number;
}

export class FlowRunGate {
  private readonly limits = new Map<string, { at: number; limit: number }>();
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(
    
    private readonly slots: () => Promise<FlowRunSlot[]>,
    private readonly options: FlowRunGateOptions,
  ) {
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.limitTtlMs ?? FLOW_RUN_LIMIT_TTL_MS;
  }

  
  async state(channelId: string): Promise<FlowRunGateState> {
    const [limit, slots] = await Promise.all([this.limitOf(channelId), this.slots()]);
    let active = 0;
    let total = 0;
    for (const slot of slots) {
      if (!occupiesRunSlot(slot.state)) continue;
      total += 1;
      if (slot.channelId === channelId) active += 1;
    }
    const ceiling = this.options.ceiling ?? null;
    const full = active >= limit || (ceiling !== null && total >= ceiling);
    return { active, limit, full, ...(ceiling !== null ? { ceiling } : {}) };
  }

  
  private async limitOf(channelId: string): Promise<number> {
    const cached = this.limits.get(channelId);
    const now = this.now();
    if (cached && now - cached.at < this.ttlMs) return cached.limit;
    try {
      const limit = await this.options.limitFor(channelId);
      this.limits.set(channelId, { at: now, limit });
      return limit;
    } catch {
      
      return FLOW_DEFAULT_MAX_CONCURRENT_RUNS;
    }
  }
}
