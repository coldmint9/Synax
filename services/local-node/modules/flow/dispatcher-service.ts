









import { flowChannelSettings, normalizeFlowChannelKind, type FlowChannel, type FlowEvent, type FlowThread } from "../../../../packages/contracts/flow.js";
import { FLOW_CHANNEL_DIGEST_KEY } from "./channel-digest-policy.js";
import { hopOverCap } from "./collaboration-policy.js";
import type { FlowDecisionApplier, FlowLedger, FlowRouteDecision, FlowRoutingIndex, FlowSignals } from "./flow-ports.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import type { FlowRouteModelOutput } from "./flow-schema.js";
import {
  fallbackDecisions,
  isActiveThread,
  mentionsOf,
  planFastPath,
  ruleDecisions,
  validateModelOutput,
  type FlowRouteContext,
  type FlowRouteMessage,
  type FlowRouteWorkspace,
} from "./router-policy.js";
import type { FlowMemberCapabilities } from "./router-policy.js";
import {
  FlowRouterInvalidOutputError,
  FlowRouterUnavailableError,
  flowRouterSnippet,
  type FlowRouterCircuit,
  type FlowRouterCircuitStatus,
  type FlowRouterModelInput,
  type FlowRouterRecentMessage,
} from "./router-model-adapter.js";



export interface FlowDispatcherOptions {
  
  batchQuietMs?: number;
  
  batchMaxWaitMs?: number;
  
  batchMaxSize?: number;
  
  heldRetryMs?: number;
  




  holdMaxMs?: number;
  
  maxModelAttempts?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  
  recentMessages?: number;
}







function channelGone(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "NOT_FOUND";
}

const DEFAULTS: Required<FlowDispatcherOptions> = {
  batchQuietMs: 300,
  batchMaxWaitMs: 1_200,
  batchMaxSize: 8,
  heldRetryMs: 30_000,
  holdMaxMs: 2_000,
  maxModelAttempts: 2,
  backoffBaseMs: 1_000,
  backoffMaxMs: 60_000,
  recentMessages: 20,
};


export const FLOW_ROUTE_FLOOR_META_KEY = "route:floor";


export const FLOW_SUMMARY_META_KEY = FLOW_CHANNEL_DIGEST_KEY;
const SCAN_PAGE = 500;

export interface FlowDispatcherDeps {
  ledger: FlowLedger;
  signals: FlowSignals;
  routingIndex: FlowRoutingIndex;
  applier: FlowDecisionApplier;
  router: FlowRouterCircuit;
  
  listChannels: () => Promise<FlowChannel[]>;
  




  listWorkspaces?: () => Promise<FlowRouteWorkspace[]>;
  options?: FlowDispatcherOptions;
  
  memberAgent?: () => boolean;
  
  memberRoster?: (channelId: string) => Promise<Array<{ agentId: string } & FlowMemberCapabilities>>;
  onError?: (channelId: string, error: unknown) => void;
  
  log?: { warn: (...args: unknown[]) => void };
}

export type FlowDispatcherState = "idle" | "batching" | "routing" | "backoff" | "stopped";

export interface FlowChannelDispatcherStatus {
  channelId: string;
  state: FlowDispatcherState;
  pending: number;
  held: number;
  restarts: number;
  lastError?: string;
  
  lastRouteMs?: number;
  
  lastRouteSource?: FlowRouteDecision["source"];
  
  lastRouteAt?: number;
}

export interface FlowDispatcherStatus {
  running: boolean;
  router: FlowRouterCircuitStatus;
  channels: FlowChannelDispatcherStatus[];
}



function routeMessage(event: FlowEvent): FlowRouteMessage | null {
  if (event.type !== "message.posted" || (event.actor.kind !== "user" && event.actor.kind !== "agent")) return null;
  const { messageId, text, replyToThreadId, options, attachments, hop, correlationId, projectId } = event.payload;
  const mentionAgentIds = options?.mentionAgentIds?.filter((id) => typeof id === "string" && id.trim() !== "");
  return {
    messageId, seq: event.seq, text,
    ...(event.actor.kind === "agent" ? { authorAgentId: event.actor.agentId } : {}),
    ...(typeof projectId === "string" && projectId.trim() ? { projectId: projectId.trim() } : {}),
    ...(typeof hop === "number" ? { hop } : {}),
    ...(correlationId ? { correlationId } : {}),
    ...(replyToThreadId ? { replyToThreadId } : {}),
    ...(mentionAgentIds?.length ? { mentionAgentIds } : {}),
    ...(attachments?.length ? { attachments } : {}),
  };
}

function threadsRevision(threads: FlowThread[]): string {
  return threads.map((t) => `${t.id}:${t.revision}:${t.status}`).sort().join("|");
}

function summaryText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const text = (value as Record<string, unknown>).text ?? (value as Record<string, unknown>).summary;
    if (typeof text === "string") return text;
  }
  return undefined;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));


function invalidAnswerFeedback(reasons: string[], uncovered: number): string {
  const parts = reasons.length ? [`被丢弃的决定：${[...new Set(reasons)].join("；")}`] : [];
  parts.push(`${uncovered} 条消息没有被有效决定覆盖（本次 batch 就是这些消息）`);
  return parts.join("。");
}



class ChannelDispatcher {
  private readonly pending = new Map<string, FlowRouteMessage>();
  private readonly held = new Map<string, FlowRouteMessage>();
  private readonly dispatched = new Set<string>();
  private readonly routeSources = new Set<FlowRouteDecision["source"]>();
  private lastRoute: { durationMs: number; source: FlowRouteDecision["source"]; at: number } | undefined;
  private state: FlowDispatcherState = "idle";
  private batchTimer: ReturnType<typeof setTimeout> | undefined;
  private batchStartedAt: number | undefined;
  private heldTimer: ReturnType<typeof setTimeout> | undefined;
  
  private heldSince: number | undefined;
  private backoffTimer: ReturnType<typeof setTimeout> | undefined;
  private chain: Promise<void> = Promise.resolve();
  private abort = new AbortController();
  private failures = 0;
  private restarts = 0;
  private lastError: string | undefined;
  private stopped = false;
  private floor = { seq: 0, version: 0 };
  
  private scannedThrough = 0;

  constructor(readonly channelId: string, private readonly deps: FlowDispatcherDeps, private readonly opts: Required<FlowDispatcherOptions>) {}

  status(): FlowChannelDispatcherStatus {
    return {
      channelId: this.channelId,
      state: this.state,
      pending: this.pending.size,
      held: this.held.size,
      restarts: this.restarts,
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.lastRoute ? { lastRouteMs: this.lastRoute.durationMs, lastRouteSource: this.lastRoute.source, lastRouteAt: this.lastRoute.at } : {}),
    };
  }

  
  private run(task: () => Promise<void>): Promise<void> {
    const next = this.chain.then(async () => {
      if (this.stopped) return;
      try {
        await task();
      } catch (error) {
        if (this.stopped) return;
        this.handleCrash(error);
      }
    });
    this.chain = next;
    return next;
  }

  private handleCrash(error: unknown): void {
    this.failures += 1;
    this.lastError = errorText(error);
    this.clearBatchTimer();
    
    if (channelGone(error)) {
      this.closeForGoneChannel();
      return;
    }
    this.deps.onError?.(this.channelId, error);
    this.state = "backoff";
    const delay = Math.min(this.opts.backoffBaseMs * 2 ** (this.failures - 1), this.opts.backoffMaxMs);
    clearTimeout(this.backoffTimer);
    this.backoffTimer = setTimeout(() => {
      this.backoffTimer = undefined;
      this.restarts += 1;
      this.state = "idle";
      void this.resync();
    }, delay);
  }

  







  private closeForGoneChannel(): void {
    if (this.stopped) return;
    const dropped = this.pending.size + this.held.size;
    this.stopped = true;
    this.state = "idle";
    this.pending.clear();
    this.held.clear();
    this.clearBatchTimer();
    clearTimeout(this.heldTimer);
    this.heldTimer = undefined;
    clearTimeout(this.backoffTimer);
    this.backoffTimer = undefined;
    this.deps.onError?.(
      this.channelId,
      new Error(`${this.lastError} (channel is gone; ${dropped} undispatched message(s) dropped)`),
    );
  }

  

  
  resync(): Promise<void> {
    return this.run(async () => {
      const floor = await this.deps.ledger.getMeta<{ seq: number }>(this.channelId, FLOW_ROUTE_FLOOR_META_KEY);
      if (floor) this.floor = { seq: Math.max(0, floor.value.seq | 0), version: floor.version };
      let after = this.floor.seq;
      const found = new Map<string, FlowRouteMessage>();
      const decided = new Set<string>();
      for (;;) {
        const page = await this.deps.ledger.read({ channelId: this.channelId, after, limit: SCAN_PAGE });
        for (const event of page.events) {
          const message = routeMessage(event);
          if (message) found.set(message.messageId, message);
          else if (event.type === "route.decided") for (const id of event.payload.messageIds) decided.add(id);
        }
        if (page.events.length === 0) {
          this.scannedThrough = Math.max(this.scannedThrough, page.headSeq);
          break;
        }
        after = page.events[page.events.length - 1]!.seq;
        if (after >= page.headSeq) {
          this.scannedThrough = Math.max(this.scannedThrough, after);
          break;
        }
      }
      for (const id of decided) this.markDispatched(id);
      for (const message of found.values()) this.enqueue(message);
      await this.persistFloor();
      this.scheduleBatch();
    });
  }

  
  ingest(events: FlowEvent[]): void {
    if (this.stopped) return;
    const ordered = [...events].sort((a, b) => a.seq - b.seq);
    let cursor = this.scannedThrough;
    for (const event of ordered) {
      if (event.seq > cursor + 1) {
        void this.resync().catch((error) => this.deps.onError?.(this.channelId, error));
        return;
      }
      cursor = Math.max(cursor, event.seq);
    }
    for (const event of ordered) {
      if (event.type === "route.decided") for (const id of event.payload.messageIds) this.markDispatched(id);
    }
    for (const event of events) {
      const message = routeMessage(event);
      if (message) this.enqueue(message);
    }
    this.scannedThrough = cursor;
    this.scheduleBatch();
  }

  private enqueue(message: FlowRouteMessage): void {
    if (this.stopped || this.dispatched.has(message.messageId) || this.held.has(message.messageId)) return;
    this.pending.set(message.messageId, message);
  }

  private markDispatched(messageId: string): void {
    this.dispatched.add(messageId);
    this.pending.delete(messageId);
    this.held.delete(messageId);
    if (this.held.size === 0) this.heldSince = undefined;
  }

  





  private async escalateHop(message: FlowRouteMessage, cap: number, channel: FlowChannel, peerNames: string[]): Promise<void> {
    const author = (await this.deps.ledger.listMembers(this.channelId))
      .find((member) => member.agentId === message.authorAgentId)?.name ?? "一位成员";
    const peers = peerNames.slice(0, 3).join("、");
    const text = peers
      ? `${author} 和 ${peers} 已经互相提问到群设置的互聊跳数上限（${cap} 跳）。这件事需要你来定方向，我先拦下来不再转给同事。`
      : `${author} 的互相提问已经到了群设置的互聊跳数上限（${cap} 跳）。这件事需要你来定方向。`;
    const result = await this.deps.ledger.append(this.channelId, [
      {
        type: "message.posted",
        actor: { kind: "system" },
        payload: {
          messageId: `flow_hop_stop_${message.messageId}`,
          text,
          ...(message.correlationId ? { correlationId: message.correlationId } : {}),
        },
        idempotencyKey: `hop:${message.messageId}`,
      },
    ]);
    if (result.duplicates[0] !== true)
      this.deps.signals.emitAppend({ channelId: this.channelId, projectId: channel.projectId, events: result.events });
    this.markDispatched(message.messageId);
  }

  

  private scheduleBatch(): void {
    if (this.stopped || this.state === "backoff" || this.pending.size === 0) {
      if (this.pending.size === 0 && this.state === "batching") this.state = "idle";
      return;
    }
    const now = Date.now();
    this.batchStartedAt ??= now;
    if (this.pending.size >= this.opts.batchMaxSize) return this.flushNow();
    const deadline = this.batchStartedAt + this.opts.batchMaxWaitMs;
    const wait = Math.max(0, Math.min(now + this.opts.batchQuietMs, deadline) - now);
    clearTimeout(this.batchTimer);
    if (this.state === "idle") this.state = "batching";
    this.batchTimer = setTimeout(() => this.flushNow(), wait);
  }

  private clearBatchTimer(): void {
    clearTimeout(this.batchTimer);
    this.batchTimer = undefined;
    this.batchStartedAt = undefined;
  }

  private flushNow(): void {
    this.clearBatchTimer();
    void this.run(async () => {
      if (this.stopped || this.pending.size === 0) return;
      const batch = [...this.pending.values()].sort((a, b) => a.seq - b.seq).slice(0, this.opts.batchMaxSize);
      this.state = "routing";
      await this.route(batch);
      await this.persistFloor();
      
      this.failures = 0;
      if (this.state === "routing") this.state = "idle";
      this.scheduleBatch();
    });
  }

  

  private async loadContext(projectId?: string): Promise<{ channel: FlowChannel; ctx: FlowRouteContext; revision: string }> {
    const [channel, members, index, workspaces] = await Promise.all([
      this.deps.ledger.getChannel(this.channelId),
      this.deps.ledger.listMembers(this.channelId),
      this.deps.routingIndex.threadIndex(this.channelId),
      
      this.deps.listWorkspaces?.().catch(() => [] as FlowRouteWorkspace[]) ?? Promise.resolve([] as FlowRouteWorkspace[]),
    ]);
    const threads = projectId ? index.filter((thread) => thread.projectId === projectId) : index;
    const candidateRoles = [...new Set(members.map((m) => m.role).filter(Boolean))];
    
    const memberAgent = this.deps.memberAgent?.() === true && members.length > 0;
    const roster = memberAgent
      ? (this.deps.memberRoster
          ? await this.deps.memberRoster(this.channelId).catch(() => undefined)
          : (await this.deps.ledger.getMeta<Array<{ agentId: string } & FlowMemberCapabilities>>(this.channelId, "member-roster").catch(() => null))?.value)
      : undefined;
    const memberCapabilities = roster?.length ? new Map(roster.map((r) => [r.agentId, r])) : undefined;
    return {
      channel,
      ctx: { channelId: this.channelId, channelKind: channel.kind, members, threads, candidateRoles, workspaces, memberAgent, ...(memberCapabilities ? { memberCapabilities } : {}) },
      revision: threadsRevision(threads),
    };
  }

  







  private async route(batch: FlowRouteMessage[]): Promise<void> {
    const startedAt = Date.now();
    this.routeSources.clear();
    try {
      
      
      for (let from = 0; from < batch.length;) {
        let end = from + 1;
        while (end < batch.length && !batch[from]!.mentionAgentIds?.length && !batch[end]!.mentionAgentIds?.length && batch[end]!.projectId === batch[from]!.projectId) end++;
        await this.routeBatch(batch.slice(from, end));
        from = end;
      }
    } finally {
      this.recordRoute(startedAt);
    }
  }

  private async routeBatch(batch: FlowRouteMessage[]): Promise<void> {
    let loaded = await this.loadContext(batch[0]?.projectId);
    const peerMessages = batch.filter((message) => message.authorAgentId);
    if (peerMessages.length && this.deps.memberAgent?.()) {
      for (const message of peerMessages) this.markDispatched(message.messageId);
      batch = batch.filter((message) => !message.authorAgentId);
      if (batch.length === 0) return;
    }
    if (batch.some((message) => message.authorAgentId)) {
      const hopCap = flowChannelSettings(loaded.channel).hop;
      for (const message of peerMessages) {
        const targets = mentionsOf(message, loaded.ctx.members)
          .filter((member) => member.agentId !== message.authorAgentId);
        
        if (targets.length && hopOverCap(message.hop ?? 0, hopCap)) {
          await this.escalateHop(message, hopCap, loaded.channel, targets.map((t) => t.name));
          continue;
        }
        const decisions = targets.map((target) => {
          const targetThread = loaded.ctx.threads
            .filter((thread) => thread.ownerAgentId === target.agentId && isActiveThread(thread))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
          return targetThread
            ? { channelId: this.channelId, messageIds: [message.messageId], action: "continue" as const, threadId: targetThread.id, agentId: target.agentId, confidence: 1, source: "fast" as const }
            : { channelId: this.channelId, messageIds: [message.messageId], action: "new_thread" as const, agentId: target.agentId, role: target.role, confidence: 1, source: "fast" as const };
        });
        if (decisions.length) {
          await Promise.all(decisions.map((decision) => this.deps.applier.apply(decision)));
          this.routeSources.add("fast");
        }
        
        this.markDispatched(message.messageId);
      }
      batch = batch.filter((message) => !message.authorAgentId);
      if (batch.length === 0) return;
    }
    const fast = planFastPath(batch, loaded.ctx);
    await this.applyAll(fast.decisions);
    let rest = fast.rest.filter((m) => !this.dispatched.has(m.messageId));
    if (rest.length === 0) return;

    
    
    if (!this.deps.router.available()) {
      await this.applyAll(ruleDecisions(rest, loaded.ctx));
      return;
    }

    let feedback: string | undefined;
    let reread = false;
    for (let attempt = 0; attempt < this.opts.maxModelAttempts; ) {
      const input = await this.modelInput(loaded.channel, loaded.ctx, rest, feedback);
      let output: FlowRouteModelOutput;
      try {
        output = await this.deps.router.route(input, this.abort.signal);
      } catch (error) {
        if (this.stopped) return;
        if (error instanceof FlowRouterInvalidOutputError) {
          
          this.warn("flow-router: model output rejected", { channelId: this.channelId, attempt: attempt + 1, reason: error.reason, raw: error.raw });
          feedback = `输出不符合格式：${error.reason}`;
          attempt += 1;
          continue;
        }
        if (!(error instanceof FlowRouterUnavailableError)) this.lastError = errorText(error);
        return this.fallback(rest, loaded.ctx);
      }
      if (this.stopped) return;
      const reloaded = await this.loadContext(batch[0]?.projectId);
      if ((reloaded.revision !== loaded.revision || reloaded.ctx.memberAgent !== loaded.ctx.memberAgent) && !reread) {
        
        reread = true;
        loaded = reloaded;
        const again = planFastPath(rest, loaded.ctx);
        await this.applyAll(again.decisions);
        rest = again.rest.filter((m) => !this.dispatched.has(m.messageId));
        if (rest.length === 0) return;
        continue;
      }
      loaded = reloaded;
      attempt += 1;
      const result = validateModelOutput(output, rest, loaded.ctx);
      for (const { decision, reason } of result.rejected) {
        this.warn("flow-router: decision dropped", {
          channelId: this.channelId, attempt, reason, decision: flowRouterSnippet(decision), ...(output.raw ? { raw: output.raw } : {}),
        });
      }
      await this.applyAll(result.decisions);
      const uncovered = rest.filter((m) => result.uncovered.includes(m.messageId) && !this.dispatched.has(m.messageId));
      if (uncovered.length === 0) return;
      if (result.rejected.length === 0) {
        this.warn("flow-router: messages left uncovered", {
          channelId: this.channelId, attempt, messageIds: uncovered.map((m) => m.messageId), ...(output.raw ? { raw: output.raw } : {}),
        });
      }
      feedback = invalidAnswerFeedback(result.rejected.map((r) => r.reason), uncovered.length);
      rest = uncovered;
    }
    
    this.warn("flow-router: falling back to rules after unusable model answers", {
      channelId: this.channelId, messageIds: rest.map((m) => m.messageId), ...(feedback ? { reason: feedback } : {}),
    });
    await this.applyAll(ruleDecisions(rest, loaded.ctx, "fallback"));
  }

  private recordRoute(startedAt: number): void {
    const source = (["fallback", "model", "fast"] as const).find((s) => this.routeSources.has(s));
    if (!source) return;
    this.lastRoute = { durationMs: Date.now() - startedAt, source, at: Date.now() };
  }

  private warn(message: string, context: Record<string, unknown>): void {
    (this.deps.log ?? logger).warn(context, message);
  }

  private async fallback(messages: FlowRouteMessage[], ctx: FlowRouteContext): Promise<void> {
    const result = fallbackDecisions(messages, ctx);
    await this.applyAll(result.decisions);
    for (const id of result.held) {
      const message = this.pending.get(id) ?? messages.find((m) => m.messageId === id);
      this.pending.delete(id);
      if (message && !this.dispatched.has(id)) this.held.set(id, message);
    }
    if (this.held.size > 0) {
      this.heldSince ??= Date.now();
      this.warn("flow-router: group messages held for the router model", {
        channelId: this.channelId,
        messageIds: [...this.held.keys()],
        heldMs: Date.now() - this.heldSince,
        holdMaxMs: this.opts.holdMaxMs,
      });
      this.scheduleHeldRetry();
    }
  }

  private async applyAll(decisions: FlowRouteDecision[]): Promise<void> {
    
    const settled = new Set(this.dispatched);
    for (const decision of decisions) {
      const ids = decision.messageIds.filter((id) => !settled.has(id));
      if (ids.length === 0) continue;
      await this.deps.applier.apply({ ...decision, messageIds: ids });
      this.routeSources.add(decision.source);
      for (const id of ids) this.markDispatched(id);
    }
  }

  private async modelInput(channel: FlowChannel, ctx: FlowRouteContext, batch: FlowRouteMessage[], feedback?: string): Promise<FlowRouterModelInput> {
    const [page, summary] = await Promise.all([
      this.deps.ledger.read({ channelId: this.channelId, before: channel.headSeq + 1, limit: this.opts.recentMessages * 3 }),
      this.deps.ledger.getMeta<unknown>(this.channelId, FLOW_SUMMARY_META_KEY),
    ]);
    const batchIds = new Set(batch.map((m) => m.messageId));
    const names = new Map(ctx.members.map((m) => [m.agentId, m.name]));
    const recent: FlowRouterRecentMessage[] = page.events
      .flatMap((e) => (e.type === "message.posted" && !batchIds.has(e.payload.messageId) ? [e] : []))
      .slice(-this.opts.recentMessages)
      .map((e) => ({
        seq: e.seq,
        messageId: e.payload.messageId,
        author: e.actor.kind === "agent" ? names.get(e.actor.agentId) ?? e.actor.agentId : e.actor.kind,
        text: e.payload.text,
      }));
    const summaryValue = summaryText(summary?.value);
    return {
      projectId: batch[0]?.projectId ?? channel.projectId,
      channel: {
        id: channel.id,
        
        kind: normalizeFlowChannelKind(channel.kind),
        name: channel.name,
        ...(flowChannelSettings(channel).routerModel
          ? { routerModel: flowChannelSettings(channel).routerModel }
          : {}),
      },
      batch,
      recent,
      threads: ctx.threads,
      members: ctx.members,
      candidateRoles: ctx.candidateRoles,
      memberAgent: ctx.memberAgent,
      workspaces: ctx.workspaces ?? [],
      ...(ctx.memberCapabilities ? { memberCapabilities: ctx.memberCapabilities } : {}),
      ...(summaryValue ? { summary: summaryValue } : {}),
      ...(feedback ? { feedback } : {}),
    };
  }

  

  
  releaseHeld(): void {
    if (this.stopped || this.held.size === 0) return;
    clearTimeout(this.heldTimer);
    this.heldTimer = undefined;
    this.heldSince = undefined;
    for (const [id, message] of this.held) {
      this.held.delete(id);
      if (!this.dispatched.has(id)) this.pending.set(id, message);
    }
    this.flushNow();
  }

  private scheduleHeldRetry(): void {
    if (this.heldTimer || this.stopped) return;
    const waited = this.heldSince === undefined ? 0 : Date.now() - this.heldSince;
    const remaining = Math.max(0, this.opts.holdMaxMs - waited);
    this.heldTimer = setTimeout(() => {
      this.heldTimer = undefined;
      if (this.stopped || this.held.size === 0) return;
      const heldFor = this.heldSince === undefined ? 0 : Date.now() - this.heldSince;
      
      
      if (heldFor >= this.opts.holdMaxMs) {
        this.warn("flow-router: hold deadline reached; deciding with rules", {
          channelId: this.channelId,
          messageIds: [...this.held.keys()],
          heldMs: heldFor,
        });
        this.routeHeldWithRules();
        return;
      }
      if (this.deps.router.available()) {
        this.releaseHeld();
        return;
      }
      this.scheduleHeldRetry();
    }, Math.min(this.opts.heldRetryMs, remaining));
  }

  




  private routeHeldWithRules(): void {
    if (this.stopped || this.held.size === 0) return;
    const messages = [...this.held.values()];
    for (const id of this.held.keys()) this.held.delete(id);
    this.heldSince = undefined;
    void this.run(async () => {
      for (const message of messages) {
        const loaded = await this.loadContext(message.projectId);
        await this.applyAll(ruleDecisions([message], loaded.ctx));
      }
      for (const message of messages)
        if (!this.dispatched.has(message.messageId) && !this.pending.has(message.messageId))
          this.pending.set(message.messageId, message);
      await this.persistFloor();
      this.scheduleBatch();
    });
  }

  

  private async persistFloor(): Promise<void> {
    const outstanding = [...this.pending.values(), ...this.held.values()].map((m) => m.seq);
    const target = outstanding.length ? Math.min(Math.min(...outstanding) - 1, this.scannedThrough) : this.scannedThrough;
    if (target <= this.floor.seq) return;
    try {
      const version = await this.deps.ledger.putMeta(this.channelId, FLOW_ROUTE_FLOOR_META_KEY, { seq: target }, this.floor.version);
      this.floor = { seq: target, version };
    } catch {
      const current = await this.deps.ledger.getMeta<{ seq: number }>(this.channelId, FLOW_ROUTE_FLOOR_META_KEY).catch(() => null);
      if (current) this.floor = { seq: Math.min(current.value.seq, target), version: current.version };
    }
  }

  

  async stop(): Promise<void> {
    this.stopped = true;
    this.abort.abort();
    this.clearBatchTimer();
    clearTimeout(this.heldTimer);
    clearTimeout(this.backoffTimer);
    this.state = "stopped";
    await this.chain.catch(() => undefined);
  }
}



export class FlowDispatcherService {
  private readonly opts: Required<FlowDispatcherOptions>;
  private readonly channels = new Map<string, ChannelDispatcher>();
  private unsubscribers: Array<() => void> = [];
  private running = false;

  constructor(private readonly deps: FlowDispatcherDeps) {
    this.opts = { ...DEFAULTS, ...deps.options };
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.unsubscribers = [
      this.deps.signals.onAppend((signal) => {
        if (!this.running) return;
        const existing = this.channels.get(signal.channelId);
        if (existing) existing.ingest(signal.events);
        else void this.dispatcher(signal.channelId).resync();
      }),
      this.deps.router.onRecover(() => {
        for (const dispatcher of this.channels.values()) dispatcher.releaseHeld();
      }),
    ];
    const channels = await this.deps.listChannels();
    await Promise.all(channels.map((c) => this.dispatcher(c.id).resync()));
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const off of this.unsubscribers) off();
    this.unsubscribers = [];
    const all = [...this.channels.values()];
    this.channels.clear();
    await Promise.all(all.map((d) => d.stop()));
  }

  
  async resync(channelId: string): Promise<void> {
    if (!this.running) return;
    await this.dispatcher(channelId).resync();
  }

  status(): FlowDispatcherStatus {
    return {
      running: this.running,
      router: this.deps.router.status(),
      channels: [...this.channels.values()].map((d) => d.status()),
    };
  }

  private dispatcher(channelId: string): ChannelDispatcher {
    let dispatcher = this.channels.get(channelId);
    if (!dispatcher) {
      dispatcher = new ChannelDispatcher(channelId, this.deps, this.opts);
      this.channels.set(channelId, dispatcher);
    }
    return dispatcher;
  }
}
