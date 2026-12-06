












import { FLOW_MESSAGE_MAX_ATTACHMENTS, type FlowMessageAttachment } from "../../../../packages/contracts/flow.js";
import {
  flowAttachmentParts,
  flowRequestId,
  type FlowDeliveryAdapter,
  type FlowDeliveryOutcome,
} from "./delivery-adapter.js";
import type {
  FlowMailBatch,
  FlowMailbox,
  FlowMailInflight,
  FlowMailItem,
  FlowThreadRepository,
} from "./thread-repository.js";


export const FLOW_UNKNOWN_ATTEMPTS = 3;

export const FLOW_MAIL_BATCH_ITEMS = 20;

const FLOW_MAIL_BATCH_TEXT_CHARS = 32_000;



export const flowBatchId = (threadId: string, from: number, through: number): string => `${threadId}:${from}-${through}`;


export function batchRangeOf(batchId: string): { from: number; through: number } | null {
  const tail = batchId.slice(batchId.lastIndexOf(":") + 1);
  const [from, through] = tail.split("-");
  const start = Number.parseInt(from ?? "", 10);
  const end = Number.parseInt(through ?? "", 10);
  return Number.isInteger(start) && Number.isInteger(end) && start > 0 && end >= start
    ? { from: start, through: end }
    : null;
}

export function pendingEntries<T extends FlowMailItem>(mailbox: { entries: T[]; deliveredThrough: number }): T[] {
  return mailbox.entries.filter((e) => e.index > mailbox.deliveredThrough);
}


export function selectBatch<T extends FlowMailItem>(mailbox: Omit<FlowMailbox, "entries"> & { entries: T[] }, sameScope?: (first: T, next: T) => boolean): FlowMailBatch | null {
  const pending = pendingEntries(mailbox).sort((a, b) => a.index - b.index);
  const first = pending[0];
  if (!first) return null;
  let through = first.index;
  let textChars = mailTextCost(first);
  const assets = new Set(first.attachments?.map((file) => file.assetId));
  for (const entry of pending.slice(1)) {
    if (entry.origin !== first.origin || entry.handoffFrom?.agentId !== first.handoffFrom?.agentId ||
        entry.handoffFrom?.sessionId !== first.handoffFrom?.sessionId || entry.index !== through + 1 || (sameScope && !sameScope(first, entry))) break;
    if (through - first.index + 1 >= FLOW_MAIL_BATCH_ITEMS) break;
    const nextTextChars = textChars + mailTextCost(entry);
    if (nextTextChars > FLOW_MAIL_BATCH_TEXT_CHARS) break;
    const nextAssets = new Set([...assets, ...(entry.attachments ?? []).map((file) => file.assetId)]);
    if (nextAssets.size > FLOW_MESSAGE_MAX_ATTACHMENTS) break;
    textChars = nextTextChars;
    for (const asset of nextAssets) assets.add(asset);
    through = entry.index;
  }
  return { batchId: flowBatchId(mailbox.threadId, first.index, through), from: first.index, through, origin: first.origin };
}

function mailTextCost(entry: FlowMailItem): number {
  return entry.text.length + (entry.focus?.length ?? 0) +
    (entry.attachments ?? []).reduce((size, file) => size + file.name.length, 0) +
    (entry.unavailableAttachmentNames ?? []).reduce((size, name) => size + name.length, 0) + 256;
}


export function flowAttachmentEvidence(
  files: FlowMessageAttachment[] | undefined,
  projectId: string,
  channelProjectId: string,
): Pick<FlowMailItem, "attachments" | "unavailableAttachmentNames"> {
  if (!files?.length) return {};
  const attachments = files.filter((file) => (file.projectId ?? channelProjectId) === projectId);
  const unavailable = files.filter((file) => (file.projectId ?? channelProjectId) !== projectId);
  return {
    ...(attachments.length ? { attachments } : {}),
    ...(unavailable.length ? { unavailableAttachmentNames: unavailable.map((file) => file.name) } : {}),
  };
}

export function uniqueMailAttachments(entries: readonly Pick<FlowMailItem, "attachments">[]): FlowMessageAttachment[] {
  const files = new Map<string, FlowMessageAttachment>();
  for (const entry of entries) {
    for (const file of entry.attachments ?? []) {
      if (!files.has(file.assetId)) files.set(file.assetId, file);
    }
  }
  return [...files.values()];
}

export function batchEntries<T extends FlowMailItem>(mailbox: { entries: T[] }, batch: Pick<FlowMailBatch, "from" | "through">): T[] {
  return mailbox.entries.filter((e) => e.index >= batch.from && e.index <= batch.through).sort((a, b) => a.index - b.index);
}






export function composeBatchInput(entries: FlowMailItem[]): string {
  return entries
    .map((entry) => {
      const speaker = entry.sourceUserMessageId ? `用户原文（消息 ${entry.sourceUserMessageId}）` : entry.origin === "user" ? "用户" : "智能体";
      const lines = [`[${entry.at}] ${speaker}：`, entry.text];
      if (entry.attachments?.length) lines.push(`[附件] ${entry.attachments.map((file) => file.name).join("、")}`);
      if (entry.unavailableAttachmentNames?.length) {
        lines.push(`[系统标注] 当前工作区无法读取这些附件：${entry.unavailableAttachmentNames.join("、")}。需要时请用户在当前工作区重新提供。`);
      }
      if (entry.correction) lines.push("[用户更正] 后续操作按这条更正执行。如涉及切换工作区，停止在原工作区修改并报告。");
      if (entry.focus) lines.push(`[系统标注] 本次投递关注：${entry.focus}`);
      return lines.join("\n");
    })
    .join("\n\n");
}


export function appendEntries(mailbox: FlowMailbox, items: Array<Omit<FlowMailItem, "index">>): FlowMailbox | undefined {
  const key = (item: Omit<FlowMailItem, "index">) => item.deliveryKey ?? item.messageId;
  const seen = new Set(mailbox.entries.map(key));
  const fresh = items.filter((item) => !seen.has(key(item)) && (seen.add(key(item)), true));
  if (!fresh.length) return undefined;
  let index = mailbox.entries.reduce((max, e) => Math.max(max, e.index), 0);
  return { ...mailbox, entries: [...mailbox.entries, ...fresh.map((item) => ({ ...item, index: ++index }))] };
}


export const FLOW_MAILBOX_KEEP_DELIVERED = 50;







export function trimDelivered<T extends Pick<FlowMailbox, "entries" | "deliveredThrough" | "lastDelivered">>(mailbox: T, keep: number): T | undefined {
  const floor = Math.min(mailbox.deliveredThrough - keep, (mailbox.lastDelivered?.from ?? Number.POSITIVE_INFINITY) - 1);
  if (!mailbox.entries.some((e) => e.index <= floor && e.index <= mailbox.deliveredThrough)) return undefined;
  return { ...mailbox, entries: mailbox.entries.filter((e) => e.index > floor || e.index > mailbox.deliveredThrough) };
}


export function acceptBatch<T extends Omit<FlowMailbox, "threadId">>(
  mailbox: T,
  batch: Pick<FlowMailBatch, "from" | "through">,
  keep: number,
): T {
  const next = {
    ...mailbox,
    inflight: null,
    deliveredThrough: Math.max(mailbox.deliveredThrough, batch.through),
    lastDelivered: { from: batch.from, through: batch.through },
  };
  return trimDelivered(next, keep) ?? next;
}



export type FlowPumpResult = "idle" | "waiting" | "delivered" | "submitting" | "blocked";

export function blockInflight<T extends FlowMailbox>(mailbox: T, inflight: FlowMailInflight, reason: string, at: string): T {
  const { requestId: _requestId, attempts: _attempts, ...batch } = inflight;
  return { ...mailbox, inflight: null, blocked: { ...batch, reason, at } };
}

export async function settleMailDelivery<T extends FlowMailbox>(
  inflight: FlowMailInflight,
  outcome: FlowDeliveryOutcome,
  update: (mutate: (mailbox: T) => T | undefined) => Promise<T>,
  keep: number,
  unknownReason: (reason: string) => string,
  now: () => string,
): Promise<FlowPumpResult> {
  const changeBatch = (mutate: (mailbox: T, current: FlowMailInflight) => T) =>
    update((mailbox) => mailbox.inflight && mailbox.inflight.batchId === inflight.batchId
      ? mutate(mailbox, mailbox.inflight) : undefined);
  switch (outcome.kind) {
    case "accepted":
      await changeBatch((mailbox) => acceptBatch(mailbox, inflight, keep));
      return "delivered";
    case "busy":
      await changeBatch((mailbox) => ({ ...mailbox, inflight: null }));
      return "waiting";
    case "rejected":
      await changeBatch((mailbox) => blockInflight(mailbox, inflight, outcome.reason, now()));
      return "blocked";
    case "unknown": {
      let blocked = false;
      await changeBatch((mailbox, current) => {
        const attempts = current.attempts + 1;
        if (attempts < FLOW_UNKNOWN_ATTEMPTS) return { ...mailbox, inflight: { ...current, attempts } };
        blocked = true;
        return blockInflight(mailbox, current, unknownReason(outcome.reason), now());
      });
      return blocked ? "blocked" : "submitting";
    }
  }
}

export function deliverMailTurn<T extends FlowMailItem>(
  delivery: FlowDeliveryAdapter, sessionId: string, requestId: string, origin: FlowMailItem["origin"],
  entries: T[], compose: (entries: T[]) => string,
): Promise<FlowDeliveryOutcome> {
  const parts = flowAttachmentParts(uniqueMailAttachments(entries));
  return delivery.deliver(sessionId, requestId, compose(entries), { origin, mode: "turn" }, parts.length ? parts : undefined);
}

export function blockPendingMail<T extends FlowMailbox>(mailbox: T, reason: string, now: () => string, skipUnchanged = false): T | undefined {
  const batch = mailbox.inflight ?? mailbox.blocked ?? selectBatch(mailbox);
  if (!batch || skipUnchanged && mailbox.blocked?.batchId === batch.batchId && mailbox.blocked.reason === reason) return undefined;
  const { batchId, from, through, origin } = batch;
  return { ...mailbox, inflight: null, blocked: { batchId, from, through, origin, reason, at: now() } };
}


export interface FlowPumpContext {
  ownerAgentId?: string;
  sessionId: string;
  
  canStart(batch: FlowMailBatch, entries: FlowMailItem[]): Promise<boolean>;
}

export interface FlowMailboxServiceDeps {
  repo: FlowThreadRepository;
  delivery: FlowDeliveryAdapter;
  now?: () => string;
}

export class FlowMailboxService {
  private readonly now: () => string;

  constructor(private readonly deps: FlowMailboxServiceDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  enqueue(channelId: string, threadId: string, items: Array<Omit<FlowMailItem, "index">>): Promise<FlowMailbox> {
    return this.deps.repo.updateMailbox(channelId, threadId, (mailbox) => {
      const next = appendEntries(mailbox, items);
      if (!next) return undefined;
      
      
      
      if (next.blocked && items.some((item) => item.origin === "user"))
        return { ...next, blocked: null };
      return next;
    });
  }

  
  async begin(channelId: string, threadId: string, live?: { batchId: string; runId: string }, expectedBatchId?: string): Promise<FlowMailInflight | null> {
    const mailbox = await this.deps.repo.updateMailbox(channelId, threadId, (mailbox) => {
      if (mailbox.inflight || mailbox.blocked) return undefined;
      const batch = selectBatch(mailbox);
      if (!batch || (expectedBatchId && batch.batchId !== expectedBatchId) || (live && batch.batchId !== live.batchId)) return undefined;
      return { ...mailbox, inflight: {
        ...batch, requestId: flowRequestId(batch.batchId), attempts: 0,
        ...(live ? { live: { runId: live.runId, accepted: false } } : {}),
      } };
    });
    return mailbox.inflight;
  }

  
  async retry(channelId: string, threadId: string): Promise<boolean> {
    let moved = false;
    await this.deps.repo.updateMailbox(channelId, threadId, (mailbox) => {
      if (!mailbox.blocked) return undefined;
      const { reason: _reason, at: _at, ...batch } = mailbox.blocked;
      moved = true;
      return { ...mailbox, blocked: null, inflight: { ...batch, requestId: flowRequestId(batch.batchId), attempts: 0 } };
    });
    return moved;
  }

  
  async block(channelId: string, threadId: string, reason: string): Promise<void> {
    await this.deps.repo.updateMailbox(channelId, threadId, (box) => blockPendingMail(box, reason, () => this.now(), true));
  }

  



  async pump(channelId: string, threadId: string, ctx: FlowPumpContext): Promise<FlowPumpResult> {
    const mailbox = await this.deps.repo.getMailbox(channelId, threadId);
    if (mailbox.blocked) return "blocked";
    if (!mailbox.inflight) {
      const batch = selectBatch(mailbox);
      if (!batch) return "idle";
      const entries = batchEntries(mailbox, batch);
      let live: { batchId: string; runId: string } | undefined;
      if (!(await ctx.canStart(batch, entries))) {
        if (!entries.some((entry) => entry.correction === "live") || entries.some((entry) => entry.attachments?.length || entry.wake))
          return "waiting";
        if (Buffer.byteLength(composeBatchInput(entries)) > 32 * 1024) return "waiting";
        const runId = await this.deps.delivery.activeFlowRun(ctx.sessionId);
        if (!runId) return "waiting";
        live = { batchId: batch.batchId, runId };
      }
      if (!(await this.begin(channelId, threadId, live, batch.batchId))) return "waiting";
    }
    return this.submitInflight(channelId, threadId, ctx.sessionId, ctx.ownerAgentId);
  }

  
  async submitInflight(channelId: string, threadId: string, sessionId: string, ownerAgentId?: string): Promise<FlowPumpResult> {
    const mailbox = await this.deps.repo.getMailbox(channelId, threadId);
    const inflight = mailbox.inflight;
    if (!inflight) return mailbox.blocked ? "blocked" : "idle";
    const entries = batchEntries(mailbox, inflight);
    const previous = entries[0]?.handoffFrom;
    if (previous && (!ownerAgentId || previous.agentId === ownerAgentId || previous.sessionId === sessionId)) return "waiting";
    if (inflight.live) return this.submitLive(channelId, threadId, sessionId, inflight, entries, inflight.live);
    const resumesStopped = entries.some((e) => e.wake);
    const outcome = await deliverMailTurn(this.deps.delivery, sessionId, inflight.requestId, inflight.origin, entries, composeBatchInput);
    if (resumesStopped && outcome.kind === "busy") {
      return "submitting";
    }
    return this.settle(channelId, threadId, inflight, entries, outcome);
  }

  private async submitLive(
    channelId: string, threadId: string, sessionId: string,
    inflight: FlowMailInflight, entries: FlowMailItem[], live: NonNullable<FlowMailInflight["live"]>,
  ): Promise<FlowPumpResult> {
    const { runId, accepted } = live;
    if (!accepted) {
      let received: boolean;
      try {
        received = await this.deps.delivery.deliverCorrection(sessionId, runId, inflight.requestId, composeBatchInput(entries));
      } catch (error) {
        if (inflight.attempts + 1 < FLOW_UNKNOWN_ATTEMPTS) {
          await this.deps.repo.updateMailbox(channelId, threadId, (m) =>
            m.inflight?.requestId === inflight.requestId ? { ...m, inflight: { ...inflight, attempts: inflight.attempts + 1 } } : undefined);
          throw error;
        }
        received = false;
      }
      if (!received) {
        
        await this.deps.repo.updateMailbox(channelId, threadId, (mailbox) => {
          if (mailbox.inflight?.requestId !== inflight.requestId) return undefined;
          const pending = mailbox.entries.map((entry) =>
            entry.correction && entry.index >= inflight.from && entry.index <= inflight.through
              ? { ...entry, correction: "queued" as const } : entry);
          return { ...mailbox, inflight: null, entries: pending };
        });
        return "waiting";
      }
      await this.deps.repo.updateMailbox(channelId, threadId, (m) =>
        m.inflight?.requestId === inflight.requestId ? { ...m, inflight: { ...inflight, live: { runId, accepted: true } } } : undefined);
    }
    return this.settle(channelId, threadId, inflight, entries, { kind: "accepted", runId, reused: accepted });
  }

  private async settle(
    channelId: string,
    threadId: string,
    inflight: FlowMailInflight,
    entries: FlowMailItem[],
    outcome: FlowDeliveryOutcome,
  ): Promise<FlowPumpResult> {
    if (outcome.kind === "accepted") {
      const destinations = new Map([[channelId, entries.map((entry) => entry.messageId)]]);
      for (const entry of entries) {
        if (!entry.receiptChannelId || entry.receiptChannelId === channelId) continue;
        const ids = destinations.get(entry.receiptChannelId);
        if (ids) ids.push(entry.messageId);
        else destinations.set(entry.receiptChannelId, [entry.messageId]);
      }
      for (const [destination, messageIds] of destinations) {
        await this.deps.repo.append(destination, [{
          type: "delivery.accepted",
          actor: { kind: "system" },
          payload: { threadId, batchId: inflight.batchId, runId: outcome.runId, messageIds },
          idempotencyKey: `delivery:${inflight.batchId}`,
        }]);
      }
    }
    return settleMailDelivery<FlowMailbox>(
      inflight, outcome, (mutate) => this.deps.repo.updateMailbox(channelId, threadId, mutate),
      FLOW_MAILBOX_KEEP_DELIVERED, (reason) => `送达结果不明，已自动重试 ${FLOW_UNKNOWN_ATTEMPTS} 次：${reason}`, () => this.now(),
    );
  }
}
