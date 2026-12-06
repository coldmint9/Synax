import { createHash } from "node:crypto";
import {
  FLOW_DEFAULT_BUDGET,
  FLOW_DEFAULT_HOP_LIMIT,
  FLOW_SETTINGS_LIMITS,
  isCollaborationFlowChannelKind,
  type FlowChannel,
  type FlowEvent,
  type FlowMember,
} from "../../../../packages/contracts/flow.js";
import type { FlowChannelDraft, FlowChannelPatch } from "./flow-ports.js";
import {
  FlowLedgerError,
  type FlowAppendDraft,
  type FlowAppendResult,
  type FlowLedger,
  type FlowMetaRecord,
  type FlowReadQuery,
  type FlowReadResult,
} from "./flow-ports.js";

interface ChannelState {
  channel: FlowChannel;
  members: Map<string, FlowMember>;
  events: FlowEvent[];
  idempotency: Map<string, { seq: number; hash: string }>;
  meta: Map<string, FlowMetaRecord>;
  
  floorSeq: number;
}

export function flowPayloadHash(draft: Pick<FlowAppendDraft, "type" | "actor" | "payload">): string {
  return createHash("sha256").update(stableJson({ type: draft.type, actor: draft.actor, payload: draft.payload })).digest("hex");
}

export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

const clone = <T>(value: T): T => structuredClone(value);


export const VOICE_BUDGET_WINDOW_MS = 60_000;

export function isCollaborationChannelKind(kind: string): boolean {
  return isCollaborationFlowChannelKind(kind);
}


function validateChannelKind(kind: unknown): void {
  if (kind !== "direct" && !isCollaborationFlowChannelKind(String(kind))) {
    throw new FlowLedgerError(`channel kind must be container, group or direct, got ${JSON.stringify(kind)}`, "VALIDATION");
  }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function clampSetting(value: unknown, range: readonly [number, number], fallback: number): number {
  const number = finiteNumber(value);
  if (number === undefined) return fallback;
  return Math.min(range[1], Math.max(range[0], Math.round(number)));
}

export function channelHopLimit(settings: { hop?: unknown } | null | undefined): number {
  return clampSetting(settings?.hop, FLOW_SETTINGS_LIMITS.hop, FLOW_DEFAULT_HOP_LIMIT);
}

export function channelBudgetLimit(settings: { budget?: unknown } | null | undefined): number {
  return clampSetting(settings?.budget, FLOW_SETTINGS_LIMITS.budget, FLOW_DEFAULT_BUDGET);
}

export function validateChannelSettings(settings: unknown): void {
  if (settings === undefined || settings === null) return;
  if (typeof settings !== "object" || Array.isArray(settings)) {
    throw new FlowLedgerError("channel settings must be a JSON object.", "VALIDATION");
  }
  const record = settings as Record<string, unknown>;
  const checks: Array<[string, readonly [number, number]]> = [
    ["hop", FLOW_SETTINGS_LIMITS.hop],
    ["budget", FLOW_SETTINGS_LIMITS.budget],
    ["concurrency", FLOW_SETTINGS_LIMITS.concurrency],
  ];
  for (const [key, range] of checks) {
    if (record[key] === undefined || record[key] === null) continue;
    const number = finiteNumber(record[key]);
    if (number === undefined) throw new FlowLedgerError(`channel settings.${key} must be a number.`, "VALIDATION");
    const rounded = Math.round(number);
    if (rounded < range[0] || rounded > range[1]) {
      throw new FlowLedgerError(`channel settings.${key} must be between ${range[0]} and ${range[1]}.`, "VALIDATION");
    }
  }
}

export function messageHop(payload: { hop?: unknown }): number {
  const hop = finiteNumber(payload.hop);
  return hop !== undefined && hop > 0 ? Math.floor(hop) : 0;
}

export function hopOverCap(hop: number, cap: number): boolean {
  return messageHop({ hop }) > Math.max(1, Math.floor(cap));
}

export function peerTarget(payload: Record<string, unknown>): string | undefined {
  const peer = payload.peer;
  if (!peer || typeof peer !== "object" || Array.isArray(peer)) return undefined;
  const to = (peer as { to?: unknown }).to;
  return typeof to === "string" && to ? to : undefined;
}

function cardKind(payload: Record<string, unknown>): string | undefined {
  const card = payload.card;
  const fromCard = card && typeof card === "object" && !Array.isArray(card) ? (card as { kind?: unknown }).kind : undefined;
  if (typeof fromCard === "string") return fromCard;
  return typeof payload.kind === "string" ? payload.kind : undefined;
}

function handoffAgentIds(payload: Record<string, unknown>): string[] {
  const card = payload.card && typeof payload.card === "object" && !Array.isArray(payload.card)
    ? payload.card as Record<string, unknown>
    : payload;
  const data = card.data && typeof card.data === "object" && !Array.isArray(card.data)
    ? card.data as Record<string, unknown>
    : card;
  return ["fromAgentId", "toAgentId", "from", "to"]
    .map((key) => data[key])
    .filter((value): value is string => typeof value === "string" && value.length > 0 && (value.startsWith("ag_") || value.includes("_")));
}

export interface VoiceCharge {
  key: string;
  limit: number;
}

export function validateKernelDraft(
  draft: FlowAppendDraft,
  memberIds: ReadonlySet<string>,
  settings: { hop?: unknown; budget?: unknown } | null | undefined,
  alreadyRecorded: boolean,
): VoiceCharge | undefined {
  if (alreadyRecorded) return undefined;
  const payload = draft.payload as unknown as Record<string, unknown>;
  if (draft.type === "card.posted" || draft.type === "card.updated") {
    if (cardKind(payload) !== "handoff") return undefined;
    for (const agentId of handoffAgentIds(payload)) {
      if (!memberIds.has(agentId)) {
        throw new FlowLedgerError(`handoff agent ${agentId} is not a member of the channel.`, "VALIDATION");
      }
    }
    return undefined;
  }
  if (draft.type !== "message.posted") return undefined;
  const to = peerTarget(payload);
  if (!to) return undefined;
  if (!draft.idempotencyKey?.trim()) {
    throw new FlowLedgerError("peer writes require an idempotencyKey.", "VALIDATION");
  }
  const actor = draft.actor as { kind?: string; agentId?: string };
  const from = actor.kind === "agent" ? actor.agentId ?? "" : "";
  if (actor.kind !== "agent" || !from) {
    throw new FlowLedgerError("peer writes require an agent actor.", "VALIDATION");
  }
  if (!memberIds.has(from)) {
    throw new FlowLedgerError(`peer actor ${from} is not a member of the channel.`, "VALIDATION");
  }
  if (!memberIds.has(to)) {
    throw new FlowLedgerError(`peer target ${to} is not a member of the channel.`, "VALIDATION");
  }
  if (from === to) {
    throw new FlowLedgerError("peer cannot target the sender.", "VALIDATION");
  }
  const hop = messageHop(payload);
  const cap = channelHopLimit(settings);
  if (hop === 0 || hopOverCap(hop, cap)) {
    throw new FlowLedgerError(`hop ${hop} exceeds channel limit ${cap}.`, "VALIDATION");
  }
  return { key: from, limit: channelBudgetLimit(settings) };
}

export interface VoiceWindow {
  start: number;
  count: number;
}

export function takeVoiceBudget(
  windows: Map<string, VoiceWindow>,
  key: string,
  limit: number,
  nowMs: number,
  windowMs = VOICE_BUDGET_WINDOW_MS,
): void {
  const perWindow = Math.max(1, Math.floor(limit));
  const window = windows.get(key);
  if (!window || nowMs - window.start >= windowMs) {
    windows.set(key, { start: nowMs, count: 1 });
    return;
  }
  if (window.count < perWindow) {
    window.count += 1;
    return;
  }
  const retry = Math.max(0, window.start + windowMs - nowMs);
  throw new FlowLedgerError(`budget exceeded; retry in ${retry} ms.`, "VALIDATION");
}







export class MemoryFlowLedger implements FlowLedger {
  private readonly channels = new Map<string, ChannelState>();
  private readonly voiceBudget = new Map<string, VoiceWindow>();
  constructor(
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  private state(channelId: string): ChannelState {
    const state = this.channels.get(channelId);
    if (!state) throw new FlowLedgerError(`Channel ${channelId} not found.`, "NOT_FOUND");
    return state;
  }

  async createChannel(input: { channel: FlowChannelDraft; members: FlowMember[] }): Promise<FlowChannel> {
    const existing = this.channels.get(input.channel.id);
    if (existing) return clone(existing.channel);
    validateChannelKind(input.channel.kind);
    validateChannelSettings(input.channel.settings);
    if (input.members.length > input.channel.memberCap) {
      throw new FlowLedgerError("members exceed memberCap.", "VALIDATION");
    }
    const channel: FlowChannel = { ...input.channel, headSeq: 0, createdAt: this.now() };
    this.channels.set(channel.id, {
      channel,
      members: new Map(input.members.map((m) => [m.agentId, clone(m)])),
      events: [],
      idempotency: new Map(),
      meta: new Map(),
      floorSeq: 0,
    });
    return clone(channel);
  }

  async getChannel(channelId: string): Promise<FlowChannel> {
    return clone(this.state(channelId).channel);
  }

  async listChannels(projectId?: string): Promise<FlowChannel[]> {
    return [...this.channels.values()]
      .filter((s) => projectId === undefined || s.channel.projectId === projectId)
      .map((s) => clone(s.channel));
  }

  async patchChannel(channelId: string, patch: FlowChannelPatch): Promise<FlowChannel> {
    const state = this.state(channelId);
    if (patch.settings !== undefined) validateChannelSettings(patch.settings);
    if (patch.memberCap !== undefined && patch.memberCap < 1) {
      throw new FlowLedgerError("channel memberCap must be at least 1.", "VALIDATION");
    }
    if (patch.name !== undefined) state.channel.name = patch.name;
    if (patch.memberCap !== undefined) state.channel.memberCap = patch.memberCap;
    
    if (patch.charter !== undefined) {
      if (patch.charter.trim()) state.channel.charter = patch.charter.trim();
      else delete state.channel.charter;
    }
    if (patch.settings !== undefined) state.channel.settings = clone(patch.settings);
    return clone(state.channel);
  }

  async deleteChannel(channelId: string): Promise<void> {
    this.state(channelId);
    this.channels.delete(channelId);
  }

  async clearChannelHistory(channelId: string): Promise<{ headSeq: number; floorSeq: number }> {
    const state = this.state(channelId);
    
    
    const headSeq = state.channel.headSeq + 1;
    state.channel.headSeq = headSeq;
    state.floorSeq = headSeq + 1;
    
    
    state.idempotency.clear();
    return { headSeq, floorSeq: state.floorSeq };
  }

  async listMembers(channelId: string): Promise<FlowMember[]> {
    return [...this.state(channelId).members.values()].map(clone);
  }

  async putMember(channelId: string, member: FlowMember): Promise<void> {
    const state = this.state(channelId);
    if (!state.members.has(member.agentId) && state.members.size >= state.channel.memberCap) {
      throw new FlowLedgerError("members exceed memberCap.", "VALIDATION");
    }
    state.members.set(member.agentId, clone(member));
  }

  async removeMember(channelId: string, agentId: string): Promise<void> {
    this.state(channelId).members.delete(agentId);
  }

  async append(channelId: string, drafts: FlowAppendDraft[]): Promise<FlowAppendResult> {
    const state = this.state(channelId);
    
    const plan = drafts.map((draft) => {
      const hash = flowPayloadHash(draft);
      const prior = draft.idempotencyKey ? state.idempotency.get(draft.idempotencyKey) : undefined;
      if (prior && prior.hash !== hash)
        throw new FlowLedgerError(`Idempotency key ${draft.idempotencyKey} reused with different content.`, "IDEMPOTENCY_CONFLICT");
      return { draft, hash, prior };
    });
    const memberIds = new Set(state.members.keys());
    const charges = plan.flatMap(({ draft, prior }) => {
      const charge = validateKernelDraft(draft, memberIds, state.channel.settings, Boolean(prior));
      return charge ? [charge] : [];
    });
    const preview = new Map([...this.voiceBudget].map(([key, window]) => [key, { ...window }]));
    const nowMs = this.nowMs();
    for (const charge of charges) {
      takeVoiceBudget(preview, `${channelId}:${charge.key}`, charge.limit, nowMs);
    }
    const events: FlowEvent[] = [];
    const duplicates: boolean[] = [];
    const batchKeys = new Map<string, number>();
    for (const { draft, hash, prior } of plan) {
      const key = draft.idempotencyKey;
      const inBatch = key ? batchKeys.get(key) : undefined;
      const existingSeq = prior?.seq ?? inBatch;
      if (existingSeq !== undefined) {
        events.push(clone(state.events.find((e) => e.seq === existingSeq)!));
        duplicates.push(true);
        continue;
      }
      const seq = state.channel.headSeq + 1;
      const event = { seq, channelId, type: draft.type, at: this.now(), actor: draft.actor, payload: draft.payload } as FlowEvent;
      state.events.push(clone(event));
      state.channel.headSeq = seq;
      if (key) {
        state.idempotency.set(key, { seq, hash });
        batchKeys.set(key, seq);
      }
      events.push(event);
      duplicates.push(false);
    }
    for (const [key, window] of preview) this.voiceBudget.set(key, window);
    return { events, duplicates, headSeq: state.channel.headSeq };
  }

  async read(query: FlowReadQuery): Promise<FlowReadResult> {
    const state = this.state(query.channelId);
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
    const floorSeq = state.floorSeq || (state.events[0]?.seq ?? 0);
    let events = state.events.filter(
      (e) =>
        e.seq >= floorSeq &&
        (query.after === undefined || e.seq > query.after) &&
        (query.before === undefined || e.seq < query.before),
    );
    events = query.before !== undefined && query.after === undefined ? events.slice(-limit) : events.slice(0, limit);
    return { events: events.map(clone), headSeq: state.channel.headSeq, floorSeq };
  }

  async getMeta<T>(channelId: string, key: string): Promise<FlowMetaRecord<T> | null> {
    const record = this.state(channelId).meta.get(key);
    return record ? (clone(record) as FlowMetaRecord<T>) : null;
  }

  async listMeta<T>(channelId: string, prefix: string): Promise<Array<FlowMetaRecord<T>>> {
    return [...this.state(channelId).meta.values()]
      .filter((r) => r.key.startsWith(prefix))
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map((r) => clone(r) as FlowMetaRecord<T>);
  }

  async putMeta<T>(channelId: string, key: string, value: T, expectedVersion: number): Promise<number> {
    const state = this.state(channelId);
    const current = state.meta.get(key)?.version ?? 0;
    if (current !== expectedVersion)
      throw new FlowLedgerError(`Meta ${key} version ${current}, expected ${expectedVersion}.`, "VERSION_CONFLICT");
    const version = current + 1;
    state.meta.set(key, { key, value: clone(value), version });
    return version;
  }
}
