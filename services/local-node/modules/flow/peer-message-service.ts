







import { createHash } from "node:crypto";
import type { FlowEvidenceRef, FlowMember, FlowPeerPeekRequest, FlowPeerPeekResult, FlowPeerPeekThread } from "../../../../packages/contracts/flow.js";
import {
  FLOW_PEER_PEEK_MAX_CHARS,
  FLOW_PEER_PEEK_MAX_THREADS,
  flowChannelSettings,
  flowThreadStatusActive,
  isCollaborationFlowChannelKind,
} from "../../../../packages/contracts/flow.js";
import { ensureMemberDirect } from "./channel-service.js";
import { hopOverCap } from "./collaboration-policy.js";
import { FlowLedgerError } from "./flow-ports.js";
import type { FlowMemberBoardRepository, FlowPeerRequestRecord } from "./member-board-repository.js";
import type { FlowMemberInboxService } from "./member-inbox-service.js";
import { FLOW_PEER_QUESTION_MAX_CHARS, FlowVoiceError, type FlowMemberVoiceBudget } from "./member-voice.js";
import type { FlowThreadRecord, FlowThreadRepository } from "./thread-repository.js";
import { FlowThreadResultRepository } from "./thread-result-repository.js";

export const FLOW_PEER_DEFAULT_DEADLINE_SEC = 600;
export const FLOW_PEER_MAX_ROUNDS = 3;

export type FlowPeerTarget = { agentId: string } | { capability: string };

export interface FlowPeerDeps {
  repo: FlowThreadRepository;
  boards: FlowMemberBoardRepository;
  inbox: FlowMemberInboxService;
  budget: FlowMemberVoiceBudget;
  
  membersWithCapability: (channelId: string, capability: string, projectId?: string) => Promise<FlowMember[]>;
  
  threadDigest: (channelId: string, threadId: string) => Promise<string | null>;
  
  escalate: (channelId: string, input: { from: string; to: string; question: string; reason: string; key: string; threadId?: string }) => Promise<void>;
  
  wake: (channelId: string, agentIds: string[]) => void;
  now?: () => string;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export class FlowPeerMessageService {
  private readonly now: () => string;

  constructor(private readonly deps: FlowPeerDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  async resolveTarget(channelId: string, from: string, to: FlowPeerTarget, projectId?: string): Promise<FlowMember> {
    if ("agentId" in to) {
      const member = await this.lookupMember(to.agentId);
      if (!member) throw new FlowVoiceError(`目录里没有成员 ${to.agentId}。`, "REFERENCE");
      if (member.agentId === from) throw new FlowVoiceError("不能问自己。", "VALIDATION");
      return member;
    }
    const local = (await this.deps.membersWithCapability(channelId, to.capability, projectId)).filter((m) => m.agentId !== from);
    if (local[0]) return local[0];
    for (const channel of await this.deps.repo.ledger.listChannels()) {
      if (channel.id === channelId) continue;
      const pool = (await this.deps.membersWithCapability(channel.id, to.capability, projectId)).filter((m) => m.agentId !== from);
      if (pool[0]) return pool[0];
    }
    throw new FlowVoiceError(`找不到具备能力 ${to.capability} 的同事；可用 peer.directory 按职责查找同事，再按 agentId 指派。`, "REFERENCE");
  }

  private async lookupMember(agentIdOrName: string): Promise<FlowMember | undefined> {
    for (const channel of await this.deps.repo.ledger.listChannels()) {
      const member = (await this.deps.repo.ledger.listMembers(channel.id)).find(
        (item) => item.agentId === agentIdOrName || item.name === agentIdOrName,
      );
      if (member) return member;
    }
    return undefined;
  }

  private async findDirectId(agentId: string): Promise<string | undefined> {
    for (const channel of await this.deps.repo.ledger.listChannels()) {
      if (channel.kind !== "direct") continue;
      const members = await this.deps.repo.ledger.listMembers(channel.id);
      if (members.some((item) => item.agentId === agentId)) return channel.id;
    }
    return undefined;
  }

  



  async ensureContainer(from: string, to: string, currentChannelId: string): Promise<string> {
    const current = await this.deps.repo.ledger.getChannel(currentChannelId);
    const currentMembers = await this.deps.repo.ledger.listMembers(currentChannelId);
    const currentIds = new Set(currentMembers.map((item) => item.agentId));
    if (isCollaborationFlowChannelKind(current.kind) && currentIds.has(from) && currentIds.has(to)) return currentChannelId;

    const matches: Array<{ id: string; createdAt: string; size: number }> = [];
    for (const channel of await this.deps.repo.ledger.listChannels()) {
      if (!isCollaborationFlowChannelKind(channel.kind)) continue;
      const members = await this.deps.repo.ledger.listMembers(channel.id);
      const ids = new Set(members.map((item) => item.agentId));
      if (ids.has(from) && ids.has(to)) matches.push({ id: channel.id, createdAt: channel.createdAt, size: members.length });
    }
    if (matches.length) {
      matches.sort((a, b) => a.size - b.size || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      return matches[0]!.id;
    }

    const fromMember = await this.lookupMember(from);
    const toMember = await this.lookupMember(to);
    if (!fromMember || !toMember) throw new FlowVoiceError("目录里找不到传话双方。", "REFERENCE");
    const pair = [from, to].sort().join("|");
    const id = `flw_ct_${createHash("sha256").update(pair).digest("hex").slice(0, 16)}`;
    const existing = await this.deps.repo.ledger.getChannel(id).catch(() => null);
    if (existing) return existing.id;
    const created = await this.deps.repo.ledger.createChannel({
      channel: {
        id,
        projectId: current.projectId,
        kind: "container",
        name: "协作容器",
        memberCap: 16,
      },
      members: [fromMember, toMember],
    });
    return created.id;
  }

  





  async peek(input: FlowPeerPeekRequest & { from: string; role: "member" | "executor" }): Promise<FlowPeerPeekResult> {
    if (input.role !== "member") return { ok: false, reason: "执行会话不能查看同事的事项；需要时在结果里提出。" };
    const to = input.to as FlowPeerPeekRequest["to"] & { capability?: unknown };
    if (!to || typeof to.agentId !== "string" || !to.agentId || "capability" in to) {
      return { ok: false, reason: "peer.peek 只接受 to: { agentId }，不支持 capability。" };
    }
    if (to.agentId === input.from) return { ok: false, reason: "不能查看自己；你自己的事项在工作台里。" };
    const channels = await this.deps.repo.ledger.listChannels();
    const members = new Map<string, FlowMember>();
    for (const channel of channels) {
      for (const member of await this.deps.repo.ledger.listMembers(channel.id)) {
        if (!members.has(member.agentId)) members.set(member.agentId, member);
      }
    }
    if (!members.has(input.from)) return { ok: false, reason: "你不在成员目录里，不能查看同事。" };
    const target = members.get(to.agentId);
    if (!target) return { ok: false, reason: `目录里没有成员 ${to.agentId}。` };

    const owned: Array<{ channelId: string; record: FlowThreadRecord }> = [];
    for (const channel of channels) {
      for (const record of await this.deps.repo.listThreads(channel.id)) {
        if (record.view.ownerAgentId !== target.agentId) continue;
        if (input.threadId && record.view.id !== input.threadId) continue;
        owned.push({ channelId: channel.id, record });
      }
    }
    const newest = (a: { record: FlowThreadRecord }, b: { record: FlowThreadRecord }) => b.record.view.updatedAt.localeCompare(a.record.view.updatedAt);
    const ended = (record: FlowThreadRecord) => Boolean(record.view.closedAt) || !flowThreadStatusActive(record.view.status);
    const summary = (record: FlowThreadRecord): FlowPeerPeekThread => ({
      threadId: record.view.id,
      title: clip(record.view.title, 100),
      status: record.view.status,
      brief: clip(record.view.brief, 160),
      updatedAt: record.view.updatedAt,
      ...(record.view.closedAt ? { closedAt: record.view.closedAt } : {}),
    });
    const results = new FlowThreadResultRepository(this.deps.repo);
    const open = owned.filter((item) => !ended(item.record)).sort(newest).slice(0, FLOW_PEER_PEEK_MAX_THREADS).map((item) => summary(item.record));
    const recentClosed: FlowPeerPeekThread[] = [];
    for (const item of owned.filter((entry) => ended(entry.record)).sort(newest).slice(0, FLOW_PEER_PEEK_MAX_THREADS)) {
      const latest = await results.latest(item.channelId, item.record.view.id).catch(() => null);
      recentClosed.push({
        ...summary(item.record),
        ...(latest ? { result: { outcome: latest.outcome, conclusion: clip(latest.conclusion, 240), at: latest.at } } : {}),
      });
    }
    const result: Extract<FlowPeerPeekResult, { ok: true }> = { ok: true, agentId: target.agentId, name: target.name, open, recentClosed };
    if (!open.length && !recentClosed.length) {
      result.empty = input.threadId ? `${target.name} 名下没有事项 ${input.threadId}。` : `${target.name} 名下还没有事项。`;
      return result;
    }
    const stamp = () => { result.updatedAt = [...open, ...recentClosed].map((item) => item.updatedAt).sort().at(-1)!; };
    stamp();
    
    while (JSON.stringify(result).length > FLOW_PEER_PEEK_MAX_CHARS && (recentClosed.length || open.length > 1)) {
      if (recentClosed.length) recentClosed.pop();
      else open.pop();
      result.truncated = true;
      stamp();
    }
    return result;
  }

  
  async ask(input: {
    channelId: string;
    from: string;
    to: FlowPeerTarget;
    question: string;
    threadId?: string;
    deadlineSec?: number;
    projectId?: string;
    
    hop: number;
    
    correlationId?: string;
  }): Promise<{ correlationId: string; to: string }> {
    const { channelId, from } = input;
    const question = input.question.trim();
    if (!question) throw new FlowVoiceError("问题不能为空。", "VALIDATION");
    if (question.length > FLOW_PEER_QUESTION_MAX_CHARS) throw new FlowVoiceError(`问题最多 ${FLOW_PEER_QUESTION_MAX_CHARS} 字。`, "VALIDATION");
    const target = await this.resolveTarget(channelId, from, input.to, input.projectId);
    const containerId = await this.ensureContainer(from, target.agentId, channelId);
    const channel = await this.deps.repo.ledger.getChannel(containerId);
    const settings = flowChannelSettings(channel);
    const at = this.now();
    const hop = input.hop + 1;
    const board = await this.deps.boards.get(containerId, from);
    const prior = input.correlationId ? board.outgoing.filter((r) => r.correlationId === input.correlationId).length : 0;
    const correlationId = input.correlationId ?? `peer_${createHash("sha256").update(`${containerId}|${from}|${target.agentId}|${question}|${at}`).digest("hex").slice(0, 12)}`;
    if (hopOverCap(hop, settings.hop) || prior >= FLOW_PEER_MAX_ROUNDS) {
      await this.deps.escalate(containerId, {
        from, to: target.agentId, question,
        reason: prior >= FLOW_PEER_MAX_ROUNDS ? `同一个问题已经来回 ${prior} 次` : `成员之间已经转了 ${hop - 1} 跳`,
        key: `${correlationId}:${prior}`,
        ...(input.threadId ? { threadId: input.threadId } : {}),
      });
      return { correlationId, to: target.agentId };
    }
    const deadlineAt = new Date(Date.parse(at) + (input.deadlineSec ?? FLOW_PEER_DEFAULT_DEADLINE_SEC) * 1000).toISOString();
    const record: FlowPeerRequestRecord = {
      correlationId, from, to: target.agentId, question, at, deadlineAt, hop, round: prior + 1, state: "open",
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.threadId ? { threadId: input.threadId } : {}),
    };
    await this.recordRequest(containerId, from, target.agentId, record);
    await this.post(containerId, from, {
      key: `peer:${correlationId}:${record.round}:request`, text: question,
      peer: { kind: "request", correlationId, to: target.agentId, ...(input.threadId ? { threadId: input.threadId } : {}) }, hop,
    });
    const digest = input.threadId ? await this.deps.threadDigest(containerId, input.threadId) : null;
    const inboxChannelId = (await this.findDirectId(target.agentId)) ?? containerId;
    await this.deps.inbox.enqueue(inboxChannelId, target.agentId, [{
      kind: "peer_request", projectId: input.projectId,
      messageId: `peer_req_${correlationId}_${record.round}`,
      text: [`${await this.nameOf(containerId, from)} 问你（${correlationId}）：${question}`, digest ? `相关事项的结构化状态：
${digest}` : ""].filter(Boolean).join("\n\n"),
      at, hop, correlationId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
    }]);
    this.deps.wake(inboxChannelId, [target.agentId]);
    return { correlationId, to: target.agentId };
  }

  
  async reply(input: { channelId: string; from: string; correlationId: string; text: string; outcome: "answered" | "declined"; evidence?: FlowEvidenceRef[] }): Promise<void> {
    const { from, correlationId } = input;
    const located = await this.findOpenRequest(input.channelId, from, correlationId);
    if (!located) throw new FlowVoiceError(`没有待答复的请求 ${correlationId}。`, "REFERENCE");
    const { channelId, request } = located;
    if (request.state !== "open") return;
    const at = this.now();
    await this.post(channelId, from, {
      key: `peer:${correlationId}:${request.round}:reply`, text: input.text,
      peer: { kind: "reply", correlationId, to: request.from, outcome: input.outcome, ...(request.threadId ? { threadId: request.threadId } : {}) },
      hop: request.hop + 1, ...(input.evidence?.length ? { evidence: input.evidence } : {}),
    });
    const inboxChannelId = (await this.findDirectId(request.from)) ?? channelId;
    await this.deps.inbox.enqueue(inboxChannelId, request.from, [{
      kind: "peer_reply", projectId: request.projectId,
      messageId: `peer_rep_${correlationId}_${request.round}`,
      text: `${await this.nameOf(channelId, from)} ${input.outcome === "declined" ? "谢绝了" : "答复了"}你的请求（${correlationId}）：${input.text}`,
      at, hop: request.hop + 1, correlationId,
      ...(request.threadId ? { threadId: request.threadId } : {}),
    }]);
    await this.settleRequest(channelId, request, input.outcome, clip(input.text, 1000));
    this.deps.wake(inboxChannelId, [request.from]);
  }

  
  async tell(input: { channelId: string; from: string; to: FlowPeerTarget; text: string; threadId?: string; hop: number; projectId?: string }): Promise<{ to: string }> {
    const target = await this.resolveTarget(input.channelId, input.from, input.to, input.projectId);
    const containerId = await this.ensureContainer(input.from, target.agentId, input.channelId);
    const channel = await this.deps.repo.ledger.getChannel(containerId);
    const settings = flowChannelSettings(channel);
    const hop = input.hop + 1;
    if (hopOverCap(hop, settings.hop)) {
      await this.deps.escalate(containerId, {
        from: input.from, to: target.agentId, question: input.text,
        reason: `成员之间已经转了 ${hop - 1} 跳`,
        key: `tell:${input.from}:${hop}:${input.text.slice(0, 40)}`,
        ...(input.threadId ? { threadId: input.threadId } : {}),
      });
      return { to: target.agentId };
    }
    const at = this.now();
    const correlationId = `tell_${createHash("sha256").update(`${input.from}|${target.agentId}|${input.text}|${at}`).digest("hex").slice(0, 12)}`;
    await this.post(containerId, input.from, {
      key: `peer:${correlationId}:inform`, text: input.text,
      peer: { kind: "inform", correlationId, to: target.agentId, ...(input.threadId ? { threadId: input.threadId } : {}) }, hop,
    });
    const inboxChannelId = (await this.findDirectId(target.agentId)) ?? containerId;
    await this.deps.inbox.enqueue(inboxChannelId, target.agentId, [{
      kind: "peer_inform", projectId: input.projectId, messageId: `peer_tell_${correlationId}`, fromAgentId: input.from,
      text: `${await this.nameOf(containerId, input.from)} 告诉你：${input.text}`, at, hop, correlationId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
    }]);
    this.deps.wake(inboxChannelId, [target.agentId]);
    return { to: target.agentId };
  }

  
  async expire(channelId: string, nowMs: number): Promise<void> {
    const channel = await this.deps.repo.ledger.getChannel(channelId);
    if (!isCollaborationFlowChannelKind(channel.kind)) return;
    for (const member of await this.deps.repo.ledger.listMembers(channelId)) {
      const board = await this.deps.boards.get(channelId, member.agentId);
      const due = board.outgoing.filter((r) => r.state === "open" && Date.parse(r.deadlineAt) <= nowMs);
      for (const request of due) {
        const wakeId = await ensureMemberDirect(this.deps.repo.ledger, {
          agentId: member.agentId,
          projectId: channel.projectId,
          member,
        });
        await this.deps.inbox.enqueue(wakeId, member.agentId, [{
          kind: "timer", projectId: request.projectId, messageId: `peer_timer_${request.correlationId}_${request.round}`,
          text: `你问 ${await this.nameOf(channelId, request.to)} 的问题（${request.correlationId}）到期还没有答复：${clip(request.question, 200)}。可以重问、换人或问用户。`,
          at: this.now(), correlationId: request.correlationId,
          ...(request.threadId ? { threadId: request.threadId } : {}),
        }]);
        await this.settleRequest(channelId, request, "expired");
        this.deps.wake(wakeId, [member.agentId]);
      }
    }
  }

  private async nameOf(channelId: string, agentId: string): Promise<string> {
    return (await this.deps.repo.ledger.listMembers(channelId)).find((m) => m.agentId === agentId)?.name ?? agentId;
  }

  private async recordRequest(containerId: string, from: string, to: string, record: FlowPeerRequestRecord): Promise<void> {
    const write = async (channelId: string, agentId: string, side: "outgoing" | "incoming") => {
      await this.deps.boards.update(channelId, agentId, (b) => (
        b[side].some((r) => r.correlationId === record.correlationId && r.round === record.round)
          ? undefined
          : { ...b, [side]: [...b[side], record] }
      ));
    };
    await write(containerId, from, "outgoing");
    await write(containerId, to, "incoming");
    const fromDirect = await this.findDirectId(from);
    const toDirect = await this.findDirectId(to);
    if (fromDirect && fromDirect !== containerId) await write(fromDirect, from, "outgoing");
    if (toDirect && toDirect !== containerId) await write(toDirect, to, "incoming");
  }

  
  private async settleRequest(containerId: string, request: FlowPeerRequestRecord, state: FlowPeerRequestRecord["state"], answer?: string) {
    const update = (channelId: string, agentId: string, side: "incoming" | "outgoing") =>
      this.deps.boards.update(channelId, agentId, (board) => ({
        ...board,
        [side]: board[side].map((r) => r.correlationId === request.correlationId && r.round === request.round &&
          r.from === request.from && r.to === request.to ? { ...r, state, ...(answer ? { answer } : {}) } : r),
      }));
    const [asker, recipient] = await Promise.all([this.findDirectId(request.from), this.findDirectId(request.to)]);
    if (asker) await update(asker, request.from, "outgoing");
    if (recipient) await update(recipient, request.to, "incoming");
    await update(containerId, request.from, "outgoing");
    await update(containerId, request.to, "incoming");
  }

  private async findOpenRequest(channelId: string, from: string, correlationId: string): Promise<{ channelId: string; request: FlowPeerRequestRecord } | null> {
    const channels = await this.deps.repo.ledger.listChannels();
    const ids = channels.filter((channel) => isCollaborationFlowChannelKind(channel.kind)).map((channel) => channel.id);
    const current = ids.indexOf(channelId);
    if (current > 0) {
      ids.splice(current, 1);
      ids.unshift(channelId);
    }
    for (const id of ids) {
      const board = await this.deps.boards.get(id, from);
      const request = [...board.incoming].reverse().find((r) => r.correlationId === correlationId);
      if (request) return { channelId: id, request };
    }
    return null;
  }

  private async post(channelId: string, from: string, input: {
    key: string; text: string; hop: number;
    peer: NonNullable<import("../../../../packages/contracts/flow.js").FlowEventPayloadMap["message.posted"]["peer"]>;
    evidence?: FlowEvidenceRef[];
  }): Promise<void> {
    try {
    await this.deps.repo.append(channelId, [{
      type: "message.posted",
      actor: { kind: "agent", agentId: from },
      payload: {
        messageId: `m_${input.key.replace(/[^a-zA-Z0-9_]/g, "_")}`,
        text: clip(input.text, 2000),
        to: { agentId: input.peer.to, ...(input.peer.threadId ? { threadId: input.peer.threadId } : {}) },
        hop: input.hop,
        correlationId: input.peer.correlationId,
        peer: input.peer,
        ...(input.evidence?.length ? { evidence: input.evidence } : {}),
      },
      idempotencyKey: input.key,
    }]);
    } catch (error) {
      if (error instanceof FlowLedgerError && error.code === "VALIDATION") {
        const retry = /retry in (\d+) ms/.exec(error.message);
        const retryMs = retry ? Number(retry[1]) : undefined;
        throw new FlowVoiceError(
          error.message.includes("budget") ? `发言太频繁，${Math.ceil((retryMs ?? 1000) / 1000)} 秒后再试。` : error.message,
          error.message.includes("budget") ? "RATE" : "VALIDATION",
          retryMs,
        );
      }
      throw error;
    }
  }
}
