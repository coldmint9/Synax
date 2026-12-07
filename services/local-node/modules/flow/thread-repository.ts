












import { mergeAcceptance, namedCriteria, writtenCriteria, type FlowAcceptanceItem } from "./thread-acceptance.js";
import type {
  FlowCard,
  FlowEvent,
  FlowMessageAttachment,
  FlowStep,
  FlowThread,
} from "../../../../packages/contracts/flow.js";
import {
  FlowLedgerError,
  type FlowAppendDraft,
  type FlowAppendResult,
  type FlowLedger,
  type FlowSignals,
} from "./flow-ports.js";
import type { FlowSessionConfig } from "./delivery-adapter.js";
import type { FlowCapabilityAssembly } from "./capability-assembly.js";



export type FlowMailOrigin = "user" | "agent";


export interface FlowMailItem {
  
  index: number;
  origin: FlowMailOrigin;
  messageId: string;
  
  deliveryKey?: string;
  
  text: string;
  
  attachments?: FlowMessageAttachment[];
  
  unavailableAttachmentNames?: string[];
  
  sourceUserMessageId?: string;
  
  receiptChannelId?: string;
  
  focus?: string;
  
  at: string;
  



  hop?: number;
  
  correlationId?: string;
  
  wake?: boolean;
  
  correction?: "live" | "queued";
  
  handoffFrom?: { agentId: string; sessionId: string };
}

export interface FlowMailBatch {
  batchId: string;
  from: number;
  through: number;
  origin: FlowMailOrigin;
}

export interface FlowMailInflight extends FlowMailBatch {
  requestId: string;
  
  live?: { runId: string; accepted: boolean };
  
  attempts: number;
}

export interface FlowMailBlocked extends FlowMailBatch {
  reason: string;
  at: string;
}

export interface FlowMailbox {
  threadId: string;
  entries: FlowMailItem[];
  deliveredThrough: number;
  inflight: FlowMailInflight | null;
  blocked: FlowMailBlocked | null;
  
  lastDelivered?: { from: number; through: number };
}

export interface FlowThreadRecord {
  acceptance?: FlowAcceptanceItem[];
  
  view: FlowThread;
  
  publishedRevision: number;
  
  publishedReplyRunId?: string;
  projectId: string;
  profileId: string;
  
  prompt: string;
  




  attachments?: FlowMessageAttachment[];
  
  sessionConfig?: FlowSessionConfig;
  
  sessionCreated: boolean;
  
  sessionError?: string;
  
  appliedKeys: string[];
  



  workId?: string;
  



  assembly?: FlowCapabilityAssembly;
  



  memberAgent?: FlowThreadMemberAgent;
}

export interface FlowThreadMemberAgent {
  
  firstOwner: string;
  
  ownerDirectChannelId?: string;
  
  requestedBy?: { channelId: string; agentId: string };
  
  selfAssignedByUser?: boolean;
  
  executorKey: string;
  
  marker: Record<string, unknown>;
  
  workDir?: string;
  
  continuations: number;
  
  continuationAttempts?: number;
  
  settledRuns: string[];
  
  interventions: string[];
}

export interface FlowCardActionRecord {
  action: string;
  option?: number;
  status: "pending" | "done";
}

export interface FlowCardRecord {
  card: FlowCard;
  publishedRevision: number;
  actions: Record<string, FlowCardActionRecord>;
}

export const threadKey = (threadId: string) => `thread:${threadId}`;
export const mailboxKey = (threadId: string) => `mailbox:${threadId}`;
export const cardKey = (cardId: string) => `card:${cardId}`;

const APPLIED_KEYS_LIMIT = 200;
const CAS_ATTEMPTS = 8;

export function emptyMailbox(threadId: string): FlowMailbox {
  return { threadId, entries: [], deliveredThrough: 0, inflight: null, blocked: null };
}

export function rememberKey(keys: string[], key: string): string[] {
  if (keys.includes(key)) return keys;
  const next = [...keys, key];
  return next.length > APPLIED_KEYS_LIMIT ? next.slice(next.length - APPLIED_KEYS_LIMIT) : next;
}

export function stepsKey(steps: FlowStep[] | undefined): string {
  return JSON.stringify(steps ?? []);
}


function withWorkspace(record: FlowThreadRecord): FlowThreadRecord {
  const legacyStatus: string = record.view.status;
  const status = legacyStatus === "paused" ? "stopped" : record.view.status;
  if (record.view.projectId === record.projectId && status === record.view.status) return record;
  return { ...record, view: { ...record.view, projectId: record.projectId, status } };
}



export interface FlowThreadRepositoryDeps {
  ledger: FlowLedger;
  signals: FlowSignals;
}





export class FlowThreadRepository {
  private readonly projects = new Map<string, string>();

  constructor(private readonly deps: FlowThreadRepositoryDeps) {}

  get ledger(): FlowLedger {
    return this.deps.ledger;
  }

  async projectId(channelId: string): Promise<string> {
    let projectId = this.projects.get(channelId);
    if (!projectId) {
      projectId = (await this.deps.ledger.getChannel(channelId)).projectId;
      this.projects.set(channelId, projectId);
    }
    return projectId;
  }

  
  async append(channelId: string, drafts: FlowAppendDraft[]): Promise<FlowAppendResult> {
    const result = await this.deps.ledger.append(channelId, drafts);
    const fresh: FlowEvent[] = result.events.filter((_, i) => !result.duplicates[i]);
    if (fresh.length) this.deps.signals.emitAppend({ channelId, projectId: await this.projectId(channelId), events: fresh });
    return result;
  }

  

  async read<T>(channelId: string, key: string): Promise<T | null> {
    return (await this.deps.ledger.getMeta<T>(channelId, key))?.value ?? null;
  }

  




  async mutate<T>(channelId: string, key: string, mutate: (current: T | null) => T | undefined): Promise<T | null> {
    for (let attempt = 0; ; attempt += 1) {
      const record = await this.deps.ledger.getMeta<T>(channelId, key);
      const current = record?.value ?? null;
      const next = mutate(current === null ? null : structuredClone(current));
      if (next === undefined) return current;
      try {
        await this.deps.ledger.putMeta(channelId, key, next, record?.version ?? 0);
        return next;
      } catch (error) {
        if (!(error instanceof FlowLedgerError) || error.code !== "VERSION_CONFLICT" || attempt >= CAS_ATTEMPTS) throw error;
      }
    }
  }

  

  getThread(channelId: string, threadId: string): Promise<FlowThreadRecord | null> {
    return this.read<FlowThreadRecord>(channelId, threadKey(threadId)).then((record) =>
      record ? withWorkspace(record) : null,
    );
  }

  
  async restoreAcceptance(channelId: string, record: FlowThreadRecord): Promise<FlowThreadRecord> {
    if (!record.memberAgent || record.acceptance) return record;
    const mailbox = await this.getMailbox(channelId, record.view.id);
    const labels = [record.prompt, ...mailbox.entries.map(entry => entry.text)].flatMap(text => writtenCriteria(text));
    const role = record.memberAgent.marker.requiredChecks;
    const roleIds = Array.isArray(role) ? role.filter((id): id is string => typeof id === "string") : [];
    const restored = mergeAcceptance(roleIds.map(id => ({ id, label: id })), namedCriteria(labels));
    return await this.updateThread(channelId, record.view.id, current =>
      current.acceptance ? undefined : { ...current, acceptance: restored }) ?? record;
  }

  async listThreads(channelId: string): Promise<FlowThreadRecord[]> {
    return (await this.deps.ledger.listMeta<FlowThreadRecord>(channelId, "thread:")).map((r) =>
      withWorkspace(r.value),
    );
  }

  
  async createThread(channelId: string, record: FlowThreadRecord): Promise<FlowThreadRecord> {
    return (await this.mutate<FlowThreadRecord>(channelId, threadKey(record.view.id), (current) => current ?? record))!;
  }

  updateThread(
    channelId: string,
    threadId: string,
    mutate: (current: FlowThreadRecord) => FlowThreadRecord | undefined,
  ): Promise<FlowThreadRecord | null> {
    return this.mutate<FlowThreadRecord>(channelId, threadKey(threadId), (current) => (current ? mutate(current) : undefined));
  }

  



  async publishThread(channelId: string, threadId: string): Promise<FlowThreadRecord | null> {
    const record = await this.getThread(channelId, threadId);
    if (!record || record.view.revision <= record.publishedRevision) return record;
    const view = record.view;
    const created = record.publishedRevision === 0;
    await this.append(channelId, [
      created
        ? { type: "thread.created", actor: { kind: "system" }, payload: { thread: view }, idempotencyKey: `thread:${view.id}:created` }
        : { type: "thread.updated", actor: { kind: "system" }, payload: { thread: view }, idempotencyKey: `thread:${view.id}:r${view.revision}` },
    ]);
    return this.updateThread(channelId, threadId, (current) =>
      current.publishedRevision >= view.revision ? undefined : { ...current, publishedRevision: view.revision },
    );
  }

  

  async getMailbox(channelId: string, threadId: string): Promise<FlowMailbox> {
    return (await this.read<FlowMailbox>(channelId, mailboxKey(threadId))) ?? emptyMailbox(threadId);
  }

  async updateMailbox(
    channelId: string,
    threadId: string,
    mutate: (current: FlowMailbox) => FlowMailbox | undefined,
  ): Promise<FlowMailbox> {
    return (await this.mutate<FlowMailbox>(channelId, mailboxKey(threadId), (current) => mutate(current ?? emptyMailbox(threadId))))
      ?? emptyMailbox(threadId);
  }

  

  getCard(channelId: string, cardId: string): Promise<FlowCardRecord | null> {
    return this.read<FlowCardRecord>(channelId, cardKey(cardId));
  }

  updateCard(
    channelId: string,
    cardId: string,
    mutate: (current: FlowCardRecord | null) => FlowCardRecord | undefined,
  ): Promise<FlowCardRecord | null> {
    return this.mutate<FlowCardRecord>(channelId, cardKey(cardId), mutate);
  }

  
  async publishCard(channelId: string, cardId: string): Promise<FlowCardRecord | null> {
    const record = await this.getCard(channelId, cardId);
    if (!record || record.card.revision <= record.publishedRevision) return record;
    const card = record.card;
    const posted = record.publishedRevision === 0;
    const thread = card.threadId ? await this.getThread(channelId, card.threadId) : null;
    const actor = thread?.view.ownerAgentId
      ? { kind: "agent" as const, agentId: thread.view.ownerAgentId, threadId: card.threadId }
      : { kind: "system" as const };
    await this.append(channelId, [
      posted
        ? { type: "card.posted", actor, payload: { card }, idempotencyKey: `card:${cardId}:posted` }
        : { type: "card.updated", actor, payload: { card }, idempotencyKey: `card:${cardId}:r${card.revision}` },
    ]);
    return this.updateCard(channelId, cardId, (current) =>
      !current || current.publishedRevision >= card.revision ? undefined : { ...current, publishedRevision: card.revision },
    );
  }

  




  async upsertCard(channelId: string, desired: Omit<FlowCard, "revision">): Promise<FlowCardRecord> {
    await this.publishCard(channelId, desired.cardId);
    const next = await this.updateCard(channelId, desired.cardId, (current) => {
      if (!current) return { card: { ...desired, revision: 1 } as FlowCard, publishedRevision: 0, actions: {} };
      const { revision, ...shape } = current.card;
      if (cardShapeKey(shape) === cardShapeKey(desired)) return undefined;
      return { ...current, card: { ...desired, revision: revision + 1 } as FlowCard };
    });
    return (await this.publishCard(channelId, desired.cardId)) ?? next!;
  }
}

function cardShapeKey(card: Omit<FlowCard, "revision">): string {
  const { cardId, kind, threadId, sourceId, state, resolution, data } = card as Omit<FlowCard, "revision"> & { data: unknown };
  return JSON.stringify([cardId, kind, threadId ?? null, sourceId ?? null, state, resolution ?? null, data]);
}
