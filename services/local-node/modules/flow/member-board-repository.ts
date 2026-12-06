










import { createHash } from "node:crypto";
import type { FlowCommitment, FlowMemberBoard, FlowMemberSchedulesEvent } from "../../../../packages/contracts/flow.js";
import type { FlowThreadRecord, FlowThreadRepository } from "./thread-repository.js";
import type { FlowThreadResultRepository } from "./thread-result-repository.js";
import type { FlowLedger } from "./flow-ports.js";
import type { FlowThreadWait } from "./thread-wait-policy.js";

export const memberBoardKey = (agentId: string) => `member-board:${agentId}`;

export async function memberSchedulesEvent(ledger: FlowLedger, sourceChannelId: string, agentId: string, channelId: string): Promise<FlowMemberSchedulesEvent> {
  const record = await ledger.getMeta<FlowMemberBoardRecord>(sourceChannelId, memberBoardKey(agentId));
  return {
    type: "live.schedules", sourceChannelId, channelId, agentId, revision: record?.version ?? 0,
    tasks: (record?.value.waits ?? []).map(({ key, threadIds, until, predicate, deadlineAt, intervalSec, pausedAt, scheduled }) =>
      ({ key, threadIds, until, predicate, deadlineAt, intervalSec, enabled: !pausedAt,
        ...(scheduled && { instruction: scheduled.instruction, repeat: scheduled.repeat }) })),
  };
}

export interface FlowHandedMessage {
  scheduleKeys?: string[];
  messageId: string;
  text: string;
  at: string;
  
  answeredAt?: string;
  
  receiptAt?: string;
}

export interface FlowPeerRequestRecord {
  correlationId: string;
  from: string;
  to: string;
  question: string;
  projectId?: string;
  threadId?: string;
  at: string;
  deadlineAt: string;
  hop: number;
  
  round: number;
  state: "open" | "answered" | "declined" | "expired";
  answer?: string;
}

export interface PendingFlowTimer {
  messageId: string;
  at: string;
  text: string;
  projectId?: string;
  threadId?: string;
  quietToUser?: boolean;
  scheduled?: boolean;
  replyOnly?: boolean;
  workId?: string;
  assigneeAgentIds?: string[];
}

export interface FlowMemberBoardRecord {
  pendingTimers?: PendingFlowTimer[];
  agentId: string;
  commitments: FlowCommitment[];
  note: string;
  handed: FlowHandedMessage[];
  
  incoming: FlowPeerRequestRecord[];
  
  outgoing: FlowPeerRequestRecord[];
  
  waits: FlowThreadWait[];
}

const HANDED_LIMIT = 100;
const PEER_LIMIT = 100;

export function emptyBoard(agentId: string): FlowMemberBoardRecord {
  return { agentId, commitments: [], note: "", handed: [], incoming: [], outgoing: [], waits: [] };
}

export function commitmentId(text: string, at: string): string {
  return `c_${createHash("sha256").update(`${text}|${at}`).digest("hex").slice(0, 10)}`;
}

const keepTail = <T>(list: T[], limit: number) => (list.length > limit ? list.slice(list.length - limit) : list);

export class FlowMemberBoardRepository {
  constructor(
    private readonly repo: FlowThreadRepository,
    private readonly results: FlowThreadResultRepository,
    private readonly schedulesChanged?: (channelId: string, agentId: string) => void,
    private readonly maintenanceChanged?: (channelId: string) => void,
  ) {}

  async get(channelId: string, agentId: string): Promise<FlowMemberBoardRecord> {
    const value = await this.repo.read<FlowMemberBoardRecord>(channelId, memberBoardKey(agentId));
    return value ? { ...emptyBoard(agentId), ...value } : emptyBoard(agentId);
  }

  async update(
    channelId: string,
    agentId: string,
    mutate: (board: FlowMemberBoardRecord) => FlowMemberBoardRecord | undefined,
  ): Promise<FlowMemberBoardRecord> {
    let schedulesChanged = false;
    let maintenanceChanged = false;
    const next = await this.repo.mutate<FlowMemberBoardRecord>(channelId, memberBoardKey(agentId), (current) => {
      const board = current ? { ...emptyBoard(agentId), ...current } : emptyBoard(agentId);
      const changed = mutate(board);
      schedulesChanged = !!changed && changed.waits !== board.waits;
      maintenanceChanged = schedulesChanged || (!!changed && changed.outgoing !== board.outgoing);
      if (!changed) return undefined;
      return {
        ...changed,
        handed: keepTail(changed.handed, HANDED_LIMIT),
        incoming: keepTail(changed.incoming, PEER_LIMIT),
        outgoing: keepTail(changed.outgoing, PEER_LIMIT),
        note: changed.note.slice(0, 1000),
      };
    });
    if (schedulesChanged) this.schedulesChanged?.(channelId, agentId);
    if (maintenanceChanged) this.maintenanceChanged?.(channelId);
    return next ?? (await this.get(channelId, agentId));
  }

  
  handMessages(channelId: string, agentId: string, messages: Array<{ messageId: string; text: string; at: string }>): Promise<FlowMemberBoardRecord> {
    return this.update(channelId, agentId, (board) => {
      const known = new Set(board.handed.map((m) => m.messageId));
      const fresh = messages.filter((m) => !known.has(m.messageId));
      if (!fresh.length) return undefined;
      return { ...board, handed: [...board.handed, ...fresh.map((m) => ({ messageId: m.messageId, text: m.text.slice(0, 600), at: m.at }))] };
    });
  }

  markAnswered(channelId: string, agentId: string, messageIds: readonly string[], at: string): Promise<FlowMemberBoardRecord> {
    const ids = new Set(messageIds);
    return this.update(channelId, agentId, (board) => {
      if (!board.handed.some((m) => ids.has(m.messageId) && !m.answeredAt)) return undefined;
      return { ...board, handed: board.handed.map((m) => (ids.has(m.messageId) && !m.answeredAt ? { ...m, answeredAt: at } : m)) };
    });
  }

  
  async view(
    channelId: string,
    agentId: string,
    options: { threads?: readonly FlowThreadRecord[]; threadLimit?: number } = {},
  ): Promise<FlowMemberBoard> {
    const [board, threads] = await Promise.all([this.get(channelId, agentId), options.threads ?? this.repo.listThreads(channelId)]);
    const owned = threads.filter((t) => t.view.ownerAgentId === agentId || pendingHandoffTo(t, agentId));
    const selected = options.threadLimit === undefined ? owned : owned
      .sort((a, b) => Number(Boolean(a.view.closedAt)) - Number(Boolean(b.view.closedAt)) || b.view.updatedAt.localeCompare(a.view.updatedAt))
      .slice(0, options.threadLimit);
    const rows = await Promise.all(selected.map(async (record) => {
      const latest = await this.results.latest(channelId, record.view.id);
      const pending = record.view.handoffs?.filter((h) => h.state === "offered").at(-1);
      return {
        threadId: record.view.id,
        title: record.view.title,
        status: record.view.status,
        ...(latest ? { outcome: latest.outcome, conclusion: latest.conclusion } : {}),
        ...(record.view.userIntervened ? { userIntervened: true } : {}),
        ...(pending ? { handoff: pending.state } : {}),
        ...(record.view.closedAt ? { closed: true } : {}),
        questions: latest?.outcome === "need_input" ? latest.questions : [],
      };
    }));
    return {
      agentId,
      threads: rows.map(({ questions: _q, ...row }) => row),
      unanswered: board.handed.filter((m) => !m.answeredAt).map(({ messageId, text, at }) => ({ messageId, text, at })),
      pendingRequests: board.incoming.filter((r) => r.state === "open").map((r) => ({
        correlationId: r.correlationId, from: r.from, question: r.question, ...(r.threadId ? { threadId: r.threadId } : {}), at: r.at,
      })),
      awaiting: board.outgoing.filter((r) => r.state === "open").map((r) => ({
        correlationId: r.correlationId, to: r.to, question: r.question, deadlineAt: r.deadlineAt,
      })),
      commitments: board.commitments.filter((c) => c.state === "open" || c.state === "transferred").slice(-20),
      openQuestions: rows.filter((r) => r.questions.length).map((r) => ({ threadId: r.threadId, questions: r.questions })),
      note: board.note,
    };
  }
}

function pendingHandoffTo(record: FlowThreadRecord, agentId: string): boolean {
  return (record.view.handoffs ?? []).some((h) => h.state === "offered" && h.to === agentId);
}
