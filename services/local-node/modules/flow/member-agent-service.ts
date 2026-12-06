import { flowBackgroundToolSchemas, isFlowBackgroundTool } from "../../../../packages/contracts/flow-background.js";
import { BackgroundError, type BackgroundService } from "../../../../packages/memory/src/background-contracts.js";
















import { createHash } from "node:crypto";
import type {
  FlowCard,
  FlowChannel,
  FlowChoiceQuestion,
  FlowEvidenceRef,
  FlowMember,
  FlowMemberBoard,
  FlowMessageAttachment,
  FlowThread,
  FlowThreadResult,
} from "../../../../packages/contracts/flow.js";
import { flowClarificationInputSchema, type FlowClarificationInput } from "../../../../packages/contracts/flow-clarification.js";
import { FLOW_POST_TEXT_INPUT_MAX_CHARS, flowChannelSettings, flowMemberMode, flowResultSupportsCompletion } from "../../../../packages/contracts/flow.js";
import { projectActivity } from "./activity-policy.js";
import { readFlowMessage, readFlowMessageEvent } from "./channel-message-read.js";
import { correlationOfEntries, hopOfEntries, hopOverCap, isEmptyWakeBack, nextAgentHop, wakeDriver } from "./collaboration-policy.js";
import { FLOW_SESSION_ID_PREFIX, findPostedMessages, flowThreadTitle, flowUnitPolicyForMember, resolveFlowThreadMode, sessionConfigOf, type FlowMemberHandoffOptions } from "./decision-applier.js";
import { flowAssemblyFromText, flowRequestsExecution, flowRequestsSwarm } from "./capability-assembly.js";
import { FLOW_SWARM_PIN_CONFLICT, flowAssemblyForExecutor, flowAssemblyFromTurn, type FlowUnitModelOption } from "./unit-session-policy.js";
import { subagentModelOptions } from "../agent-runtime/subagent-models.js";
import { FLOW_USER_STOP_REASON, type FlowDeliveryAdapter, type FlowRuntimePort, type FlowSessionSnapshot } from "./delivery-adapter.js";
import { FlowLedgerError, type FlowAppendDraft } from "./flow-ports.js";
import { consecutiveOutcomes, continuationTrigger, FLOW_HANDOFF_EXPIRE_MS } from "./handoff-policy.js";
import { FlowHandoffService, memberExecutorKey, type FlowExecutorSetup } from "./handoff-service.js";
import { flowAttachmentEvidence, pendingEntries, uniqueMailAttachments, type FlowMailboxService } from "./mailbox-service.js";
import { FlowMemberScheduleService } from "./member-schedule-service.js";
import { commitmentId, FlowMemberBoardRepository, memberSchedulesEvent } from "./member-board-repository.js";
import { canStartFrom, FLOW_MEMBER_REQUEST_PREFIX, FlowMemberInboxService, memberInboxDeliveryKey, stripMemberTurnSuffix, type FlowMemberInboxItem } from "./member-inbox-service.js";
import { FLOW_MEMBER_SESSION_PREFIX, FlowMemberSessionService, type FlowMemberSessionRecord } from "./member-session-service.js";
import type { FlowMemberActivityProjector } from "./member-activity-projector.js";
import {
  checkPostDetail,
  checkPostShape,
  checkPostVisualization,
  checkCompletionEvidence,
  checkVoiceIdentity,
  checkVoiceReferences,
  FLOW_NOTE_MAX_CHARS,
  FLOW_POST_MAX_CHARS,
  FLOW_MEMBER_RESULT_VOICE_HINT,
  FlowMemberVoiceBudget,
  FlowVoiceError,
  hasCompletionClaim,
} from "./member-voice.js";
import type { FlowMemberDirectoryService } from "./member-directory-service.js";
import { memberUpdateSchema } from "../../../../packages/contracts/flow-member-update.js";
import { recruitMembersSchema } from "../../../../packages/contracts/flow-recruitment.js";
import { canonicalDirectoryMember, directoryHoldings } from "./member-directory-index.js";
import { coordinatesExecution, hasCustomDuties } from "./member-assignment-policy.js";
import { MemberCollaborationRules, messageAssignees, ruleAssignee } from "./member-collaboration-rules.js";
import { FlowPeerMessageService, type FlowPeerTarget } from "./peer-message-service.js";
import { ensureMemberDirect } from "./channel-service.js";
import { FLOW_RECONCILE_INTERVAL_MS, type FlowReconciler } from "./reconciler.js";
import { FlowRelayService, type FlowRelayInput } from "./relay-service.js";
import { mentionedMembers } from "./router-policy.js";
import { rememberKey, type FlowMailItem, type FlowThreadRecord, type FlowThreadRepository } from "./thread-repository.js";
import {
  clampWaitDeadlineSec,
  clampWaitTickSec,
  threadWaitKey,
  THREAD_WAIT_DEADLINE_SEC_DEFAULT,
  THREAD_WAIT_PREDICATE_MAX,
  waitEvidenceKey,
  type FlowThreadWait,
} from "./thread-wait-policy.js";
import { flowWorkId, FlowWorkLedger, type FlowWorkRecord } from "./work-ledger.js";
import {
  FlowThreadResultRepository,
  runSettledResult, settledResult,
} from "./thread-result-repository.js";

import { acceptanceInstructions, acceptanceLabels, asksToAbandonAcceptance, mergeAcceptance, namedCriteria, pendingAcceptance, withCurrentAcceptance, writtenCriteria } from "./thread-acceptance.js";

export const FLOW_MEMBER_ROSTER_KEY = "member-roster";

export const FLOW_MAX_MEMBER_RUNS_ENV = "SYNAX_FLOW_MAX_MEMBER_RUNS";

export const FLOW_APPROVAL_BLOCK_MS = 5 * 60_000;

export const FLOW_MEMBER_RUN_RETRIES = 3;

const ACTIVE = new Set(["queued", "running", "stopping", "waiting_permission", "waiting_input"]);
const ACCEPTS = new Set(["idle", "completed", "failed", "interrupted", "cancelled", "paused"]);
const UNFINISHED = new Set(["running", "queued", "waiting", "blocked", "paused"]);


export interface FlowMemberRosterEntry {
  agentId: string;
  name: string;
  roleName: string;
  summary: string;
  capabilities: Array<{ id: string; description: string }>;
}

export interface FlowMemberAgentDeps {
  schedulesChanged?: (channelId: string, agentId: string) => void;
  maintenanceChanged?: (channelId: string) => void;
  directory?: Pick<FlowMemberDirectoryService, "recruit" | "patch">;
  background?: () => Promise<BackgroundService | null>;
  repo: FlowThreadRepository;
  runtime: FlowRuntimePort;
  delivery: FlowDeliveryAdapter;
  mailbox: FlowMailboxService;
  reconciler: FlowReconciler;
  
  workspaceDir?: (projectId: string) => string | null;
  workspaceName?: (projectId: string) => string;
  defaultProfileId: string;
  



  activity?: FlowMemberActivityProjector;
  maxMemberRuns?: number;
  now?: () => string;
  onError?: (scope: string, error: unknown) => void;
}

export interface FlowAgentToolCall {
  sessionId: string;
  runId: string | null;
  toolId: string;
  args: Record<string, unknown>;
}

export class FlowAgentToolError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "FlowAgentToolError";
  }
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
interface RecoveryReview {
  inspectedBy: string;
  attempted?: string;
  blocker?: string;
  at?: string;
}
const recoveryBlockerKey = (threadId: string, runId: string) => `recovery-blocker:${threadId}:${runId}`;
const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const strs = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim()) : []);

interface Marker {
  dispatchOnly?: boolean;
  role?: string;
  channelId: string;
  agentId?: string;
  threadId?: string;
  epoch?: number;
  requiredChecks?: string[];
}

export class FlowMemberAgentService {
  readonly results: FlowThreadResultRepository;
  readonly boards: FlowMemberBoardRepository;
  readonly inbox: FlowMemberInboxService;
  readonly sessions: FlowMemberSessionService;
  readonly peer: FlowPeerMessageService;
  readonly handoff: FlowHandoffService;
  readonly relay: FlowRelayService;
  readonly schedules: FlowMemberScheduleService;
  private readonly works: FlowWorkLedger;
  private readonly rules: MemberCollaborationRules;
  private readonly voice = new FlowMemberVoiceBudget();
  private readonly now: () => string;
  private readonly bySession = new Map<string, { channelId: string; agentId: string }>();
  
  private readonly toldColleague = new Set<string>();
  private readonly pumping = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();

  constructor(private readonly deps: FlowMemberAgentDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
    this.rules = new MemberCollaborationRules(deps.repo);
    this.works = new FlowWorkLedger(deps.repo, this.now);
    this.results = new FlowThreadResultRepository(deps.repo);
    this.boards = new FlowMemberBoardRepository(deps.repo, this.results, deps.schedulesChanged, deps.maintenanceChanged);
    this.inbox = new FlowMemberInboxService({ repo: deps.repo, delivery: deps.delivery, ...(deps.now ? { now: deps.now } : {}) });
    this.schedules = new FlowMemberScheduleService(this.boards, this.inbox, this.now);
    this.sessions = new FlowMemberSessionService({ repo: deps.repo, runtime: deps.runtime, defaultProfileId: deps.defaultProfileId, ...(deps.onError ? { onError: deps.onError } : {}), ...(deps.now ? { now: deps.now } : {}) });
    const wake = (channelId: string, agentIds: string[]) => { for (const id of agentIds) this.wake(channelId, id); };
    this.peer = new FlowPeerMessageService({
      repo: deps.repo, boards: this.boards, inbox: this.inbox, budget: this.voice,
      membersWithCapability: (c, cap) => this.membersWithCapability(c, cap),
      threadDigest: (c, t) => this.threadDigest(c, t),
      escalate: (c, input) => this.escalate(c, `${input.reason}，需要你决定`, `peer-escalate:${input.key}`, {
        fromAgentId: input.from,
        ...(input.threadId ? { threadId: input.threadId } : {}),
      }),
      wake,
      ...(deps.now ? { now: deps.now } : {}),
    });
    this.relay = new FlowRelayService({
      repo: deps.repo, inbox: this.inbox,
      resolveTarget: (c, from, to) => this.peer.resolveTarget(c, from, to),
      wake: (c, id) => this.wake(c, id),
      ...(deps.now ? { now: deps.now } : {}),
    });
    this.handoff = new FlowHandoffService({
      repo: deps.repo, results: this.results, boards: this.boards, inbox: this.inbox,
      mailbox: deps.mailbox, reconciler: deps.reconciler, runtime: deps.runtime,
      lookupMember: id => this.lookupMemberAnywhere(id),
      resolveColleague: (channelId, from, to, projectId) => this.peer.resolveTarget(channelId, from, to, projectId),
      membersWithCapability: (c, cap) => this.membersWithCapability(c, cap),
      escalate: (c, t, text, key) => this.escalate(c, text, key, { threadId: t }),
      wake,
      executorSetup: (c, record, owner) => this.executorSetup(c, record, owner),
      ...(deps.now ? { now: deps.now } : {}),
    });
  }

  

  private async channel(channelId: string): Promise<FlowChannel> {
    return this.deps.repo.ledger.getChannel(channelId);
  }

  private async lookupMemberAnywhere(agentId: string): Promise<FlowMember | undefined> {
    for (const channel of await this.deps.repo.ledger.listChannels()) {
      const member = (await this.deps.repo.ledger.listMembers(channel.id)).find((item) => item.agentId === agentId);
      if (member) return member;
    }
    return undefined;
  }

  
  private async userVisibleChannel(sessionChannelId: string, agentId: string): Promise<string> {
    const session = await this.channel(sessionChannelId);
    const poster = (await this.deps.repo.ledger.listMembers(sessionChannelId)).find((item) => item.agentId === agentId)
      ?? (await this.lookupMemberAnywhere(agentId));
    if (!poster) return sessionChannelId;
    return ensureMemberDirect(this.deps.repo.ledger, {
      agentId,
      projectId: session.projectId,
      member: poster,
    });
  }

  
  private async memberHomeChannel(agentId: string, hintId: string): Promise<string> {
    if (await this.sessions.get(hintId, agentId)) return hintId;
    for (const channel of await this.deps.repo.ledger.listChannels()) {
      if (await this.sessions.get(channel.id, agentId)) return channel.id;
    }
    return hintId;
  }


  private async openThreadsOf(channelId: string): Promise<Map<string, number>> {
    const load = new Map<string, number>();
    for (const t of await this.deps.repo.listThreads(channelId))
      if (UNFINISHED.has(t.view.status) && !t.view.closedAt) load.set(t.view.ownerAgentId, (load.get(t.view.ownerAgentId) ?? 0) + 1);
    return load;
  }

  
  async membersWithCapability(channelId: string, capability: string): Promise<FlowMember[]> {
    const members = await this.deps.repo.ledger.listMembers(channelId);
    const load = await this.openThreadsOf(channelId);
    const holders = members.filter((member) => member.capabilities?.some((entry) => entry.id === capability));
    return [...holders].sort((a, b) => (load.get(a.agentId) ?? 0) - (load.get(b.agentId) ?? 0) || a.joinedSeq - b.joinedSeq);
  }

  
  async roster(channelId: string): Promise<FlowMemberRosterEntry[]> {
    const members = await this.deps.repo.ledger.listMembers(channelId);
    const out: FlowMemberRosterEntry[] = members.map((member) => ({
      agentId: member.agentId,
      name: member.name,
      roleName: member.role,
      summary: member.instructions?.trim() ?? "",
      capabilities: (member.capabilities ?? []).map((c) => ({ id: c.id, description: c.description })),
    }));
    await this.deps.repo.mutate<FlowMemberRosterEntry[]>(channelId, FLOW_MEMBER_ROSTER_KEY, (current) => (JSON.stringify(current) === JSON.stringify(out) ? undefined : out));
    return out;
  }

  
  private async colleagues(agentId: string): Promise<FlowMemberRosterEntry[]> {
    const members = [...(await directoryHoldings(this.deps.repo.ledger)).values()].map(canonicalDirectoryMember);
    return members.flatMap((member) => {
      if (member.agentId === agentId) return [];
      return [{
        agentId: member.agentId, name: member.name, roleName: member.role,
        summary: member.instructions?.trim() ?? "", capabilities: member.capabilities ?? [],
      }];
    });
  }

  private async messageAssignments(messages: Array<{ messageId: string; text: string; mentionAgentIds?: string[] }>) {
    const result = new Map<string, string[]>();
    const tagged = messages.filter(message => message.mentionAgentIds?.length);
    if (!tagged.length) return result;
    const directory = await directoryHoldings(this.deps.repo.ledger);
    for (const message of tagged) {
      const mentioned = message.mentionAgentIds!.flatMap(id => {
        const holdings = directory.get(id);
        return holdings ? [canonicalDirectoryMember(holdings)] : [];
      });
      result.set(message.messageId, messageAssignees(message.text, mentioned));
    }
    return result;
  }

  async coordinatesLocalItem(channelId: string, agentId: string, projectId: string,
    messages: Array<{ messageId: string; text: string; mentionAgentIds?: string[] }>): Promise<boolean> {
    if ((await this.channel(channelId)).kind !== "direct") return false;
    const [contact] = await this.deps.repo.ledger.listMembers(channelId);
    if (contact?.agentId !== agentId || !coordinatesExecution(contact)) return false;
    const assignments = await this.messageAssignments(messages);
    const named = new Set([...assignments.values()].flat());
    if (named.size) return named.size !== 1 || !named.has(agentId);
    return ruleAssignee(await this.rules.read(channelId, agentId), messages.map(message => message.text)) !== agentId;
  }

  

  






  async handToMember(
    channelId: string,
    agentId: string,
    messages: Array<{ messageId: string; text: string; at: string; threadId?: string; attachments?: FlowMessageAttachment[]; mentionAgentIds?: string[] }>,
    opts: FlowMemberHandoffOptions = {},
  ): Promise<void> {
    const workspaceName = opts.projectId ? this.deps.workspaceName?.(opts.projectId) ?? opts.projectId : undefined;
    const assignments = await this.messageAssignments(messages);
    await this.boards.handMessages(channelId, agentId, messages);
    await this.inbox.enqueue(channelId, agentId, messages.map((m) => ({
      kind: "user_message" as const,
      messageId: m.messageId,
      sourceMessageId: m.messageId,
      deliveryKey: memberInboxDeliveryKey({ ...opts, messageId: m.messageId, threadId: m.threadId }),
      text: m.text,
      at: m.at,
      ...(m.mentionAgentIds?.length ? { mentionAgentIds: m.mentionAgentIds, assigneeAgentIds: assignments.get(m.messageId) ?? [] } : {}),
      ...(m.attachments?.length ? { attachments: m.attachments } : {}),
      ...(m.threadId ? { threadId: m.threadId } : {}),
      ...(opts.workId ? { workId: opts.workId } : {}),
      ...(opts.focus ? { focus: opts.focus } : {}),
      ...(opts.mode ? { routeMode: opts.mode } : {}),
      ...(opts.needsHandoff ? { needsHandoff: true } : {}),
      ...(opts.executionRequested ? { executionRequested: true } : {}),
      ...(opts.respondOnly ? { respondOnly: true } : {}),
      ...(opts.takenBy ? { takenBy: opts.takenBy } : {}),
      ...(opts.replyOnly ? { replyOnly: true } : {}),
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(workspaceName ? { workspaceName } : {}),
    })));
    this.wake(channelId, agentId);
  }

  
  async notifyControl(channelId: string, threadId: string, control: string): Promise<void> {
    const record = await this.deps.repo.getThread(channelId, threadId);
    if (!record?.memberAgent) return;
    const label = control === "pause" ? "暂停" : control === "resume" ? "继续" : "停止";
    await this.inbox.enqueue(channelId, record.view.ownerAgentId, [{
      kind: "thread_blocked", projectId: record.view.projectId, messageId: `control_${threadId}_${control}_${record.view.revision}`, threadId, at: this.now(),
      replyOnly: true, text: `用户让事项「${record.view.title}」${label}了。`,
    }]);
    this.wake(channelId, record.view.ownerAgentId);
  }

  

  wake(channelId: string, agentId: string): void {
    const key = `${channelId}:${agentId}`;
    if (this.pumping.has(key)) {
      this.again.add(key);
      return;
    }
    const run = (async () => {
      do {
        this.again.delete(key);
        try {
          await this.pumpMember(channelId, agentId);
        } catch (error) {
          this.deps.onError?.(`member ${agentId}`, error);
        }
      } while (this.again.has(key));
    })().finally(() => this.pumping.delete(key));
    this.pumping.set(key, run);
  }

  
  async settled(): Promise<void> {
    while (this.pumping.size) await Promise.all([...this.pumping.values()]);
  }

  private async memberRunsActive(): Promise<number> {
    let n = 0;
    for (const id of this.bySession.keys()) {
      const s = await this.deps.runtime.getSession(id).catch(() => null);
      if (s && ACTIVE.has(s.status ?? "")) n += 1;
    }
    return n;
  }

  private async pumpMember(channelId: string, agentId: string): Promise<void> {
    const box = await this.inbox.get(channelId, agentId);
    const pending = box.entries.some((e) => e.index > box.deliveredThrough);
    if (!pending && !box.inflight) return;
    const members = await this.deps.repo.ledger.listMembers(channelId);
    const member = members.find((m) => m.agentId === agentId);
    if (!member) {
      this.deps.activity?.forget(channelId, agentId);
      return;
    }
    if (!box.blocked) this.deps.maintenanceChanged?.(channelId);
    const channel = await this.channel(channelId);
    const next = box.entries.find((entry) => entry.index === (box.inflight?.from ?? box.deliveredThrough + 1));
    const linked = !next?.projectId && next?.threadId ? await this.deps.repo.getThread(channelId, next.threadId) : null;
    const projectId = next?.projectId ?? linked?.view.projectId ?? channel.projectId;
    let record = await this.sessions.get(channelId, agentId);
    
    const live = record ? await this.deps.runtime.getSession(record.sessionId) : null;
    
    const inflight = box.inflight;
    if (inflight && record) {
      const mixed = box.entries.some((entry) => entry.index >= inflight.from && entry.index <= inflight.through &&
        (entry.projectId !== next?.projectId || !entry.projectId && entry.threadId !== next?.threadId));
      if ((mixed || (record.projectId ?? channel.projectId) !== projectId) &&
          !await this.deps.delivery.lookup(record.sessionId, inflight.requestId)) {
        await this.inbox.releaseReservation(channelId, agentId, inflight.requestId);
        this.wake(channelId, agentId);
        return;
      }
    }
    if (!record?.created || !live || (!box.inflight && !ACTIVE.has(live.status ?? ""))) {
      try {
        record = await this.sessions.ensure({ channel, member, projectId });
      } catch (error) {
        await this.systemNote(channelId, `${member.name} 暂时无法接手，消息已保留。`, `member-create:${agentId}:${box.deliveredThrough}`);
        throw error;
      }
    }
    this.bySession.set(record.sessionId, { channelId, agentId });
    await this.roster(channelId).catch(() => undefined);
    const sessionId = record.sessionId;
    const sessionProjectId = record.projectId ?? channel.projectId;
    const result = await this.inbox.pump(channelId, agentId, {
      sessionId,
      attachmentScope: { projectId: sessionProjectId, channelProjectId: channel.projectId },
      onRunStarted: (runId) => {
        this.deps.activity?.trackRun({ channelId, agentId, sessionId }, runId);
      },
      beforeDeliver: async (entries) => {
        const assembly = flowAssemblyFromTurn(entries);
        const recovery = entries.some(entry => entry.recoverWork);
        const coordinator = coordinatesExecution(member);
        const reassignment = entries.some(entry => entry.needsHandoff);
        const hasWork = entries.some(entry => entry.workId && canStartFrom(entry));
        const showTeam = recovery || reassignment || hasWork && (channel.kind === "direct" || coordinator);
        const colleagues = showTeam ? await this.colleagues(agentId) : [];
        const dispatchPeers = colleagues.slice(0, 32).map((peer) =>
          `${peer.name} (${peer.agentId})：${peer.roleName} · ${clip(peer.summary, 180)} · ${peer.capabilities.map((c) => c.id).join(", ")}`);
        const book = await this.rules.read(channelId, agentId);
        const dispatchOnly = recovery || reassignment || entries.some((entry) => {
          if (!entry.workId || !canStartFrom(entry)) return false;
          const assigned = ruleAssignee(book, [entry.text]);
          const explicit = entry.assigneeAgentIds?.some(id => id !== agentId) || assigned && assigned !== agentId;
          const chooseOwner = coordinator || (channel.kind === "direct" && hasCustomDuties(member) && colleagues.length > 0);
          return explicit || (chooseOwner && (entry.executionRequested || flowRequestsExecution(entry.text)));
        });
        const collaborationRules = [...book.rules].reverse().map((rule) => rule.text);
        await this.deps.runtime.patchMarker?.(sessionId, { assembly, dispatchPeers, dispatchOnly, coordinatesExecution: coordinator, collaborationRules });
      },
      canStart: async () => {
        const state = (await this.deps.runtime.getSession(sessionId))?.status ?? null;
        if (!state || !ACCEPTS.has(state) || sessionProjectId !== projectId) return false;
        const cap = this.deps.maxMemberRuns ?? Number(process.env[FLOW_MAX_MEMBER_RUNS_ENV] || 0);
        return !(cap > 0 && (await this.memberRunsActive()) >= cap);
      },
    });
    if (result === "delivered") await this.sessions.countTurn(channelId, agentId, sessionId);
    if (result === "retrying") {
      
      
      
      this.wake(channelId, agentId);
      return;
    }
    if (result === "blocked") {
      
      const box = await this.inbox.get(channelId, agentId);
      if (box.blocked) {
        
        
        
        this.deps.activity?.settle(channelId, agentId);
        await this.systemNote(
          channelId,
          `${member.name} 暂时无法接手，消息已保留。`,
          `member-blocked:${agentId}:${box.blocked.batchId}`,
        );
      }
    }
  }

  private readonly memberSessionPasses = new Map<string, Promise<boolean>>();

  
  onMemberSession(sessionId: string): Promise<boolean> {
    const existing = this.memberSessionPasses.get(sessionId);
    if (existing) return existing;
    const pass = this.reconcileMemberSession(sessionId).finally(() => this.memberSessionPasses.delete(sessionId));
    this.memberSessionPasses.set(sessionId, pass);
    return pass;
  }

  private async reconcileMemberSession(sessionId: string): Promise<boolean> {
    let target = this.bySession.get(sessionId);
    if (!target) {
      const marker = await this.markerOf(sessionId);
      if (marker?.role !== "member" || !marker.agentId) return false;
      target = { channelId: marker.channelId, agentId: marker.agentId };
      this.bySession.set(sessionId, target);
    }
    const { channelId, agentId } = target;
    const session = await this.deps.runtime.getSession(sessionId);
    
    const current = await this.sessions.get(channelId, agentId);
    if (!current || current.sessionId === sessionId) await this.projectWork(channelId, agentId, sessionId, session);
    if (!session) return false;
    if (ACTIVE.has(session.status ?? "")) {
      this.deps.maintenanceChanged?.(channelId);
      return true;
    }
    const runs = await this.deps.runtime.listRuns(sessionId);
    const latest = runs.find((r) => r.requestId?.startsWith(FLOW_MEMBER_REQUEST_PREFIX));
    if (latest && (latest.status === "completed" || latest.status === "failed")) {
      const key = `member-run:${latest.runId}`;
      const record = await this.sessions.get(channelId, agentId);
      if (record?.sessionId === sessionId && !(record as FlowMemberSessionRecord & { handled?: string[] }).handled?.includes(key)) {
        await this.finishMemberRun(channelId, agentId, sessionId, latest.runId, latest.status, latest.requestId!, runs, session.resultSummary ?? null);
        await this.deps.repo.mutate<FlowMemberSessionRecord & { handled?: string[] }>(channelId, `member-session:${agentId}`, (r) =>
          r ? { ...r, handled: rememberKey(r.handled ?? [], key) } : undefined);
      }
    }
    this.wake(channelId, agentId);
    return false;
  }

  private async awaitsDispatch(channelId: string, agentId: string, entries: FlowMemberInboxItem[]): Promise<boolean> {
    for (const entry of entries) {
      if (!entry.needsHandoff || !entry.threadId) continue;
      const item = await this.deps.repo.getThread(channelId, entry.threadId);
      if (item?.view.ownerAgentId === agentId && !item.view.handoffs?.some(h => h.state === "offered")) return true;
    }
    const [book, board] = await Promise.all([this.rules.read(channelId, agentId), this.boards.get(channelId, agentId)]);
    const requests = entries.filter(entry => entry.workId && canStartFrom(entry) && (
      entry.executionRequested || flowRequestsExecution(entry.text) || entry.assigneeAgentIds?.some(id => id !== agentId) || ruleAssignee(book, [entry.text])
    ));
    if (!requests.length) return false;
    const scheduled = new Set(board.handed.filter((m) => m.scheduleKeys?.length).map((m) => m.messageId));
    const refs = new Set(requests.flatMap((entry) =>
      !scheduled.has(entry.messageId) && !this.rules.taught(book, channelId, entry.messageId) ? entry.workId ?? [] : []));
    const works = await Promise.all([...refs].map((ref) => this.works.get(channelId, ref)));
    return works.some((work) => !work?.threadId);
  }

  
  private async projectWork(channelId: string, agentId: string, sessionId: string, session: FlowSessionSnapshot | null): Promise<void> {
    await this.deps.activity?.project({ channelId, agentId, sessionId, session }).catch((error) => {
      this.deps.onError?.(`member activity ${agentId}`, error);
    });
  }

  private async finishMemberRun(channelId: string, agentId: string, sessionId: string, runId: string, status: string, requestId: string, runs: Array<{ requestId?: string; status: string }>, answer: string | null): Promise<void> {
    const baseRequestId = stripMemberTurnSuffix(requestId);
    const entries = await this.inbox.batchOf(channelId, agentId, baseRequestId);
    const reportKey = settlementReportKey(agentId, entries);
    const members = await this.deps.repo.ledger.listMembers(channelId);
    const name = members.find((m) => m.agentId === agentId)?.name ?? agentId;
    if (status === "failed") {
      const failures = runs.filter((r) => r.requestId?.startsWith(FLOW_MEMBER_REQUEST_PREFIX)).findIndex((r) => r.status !== "failed");
      const streak = failures === -1 ? runs.length : failures;
      const record = await this.sessions.get(channelId, agentId);
      if (streak < FLOW_MEMBER_RUN_RETRIES && record) {
        const retry = await this.deps.runtime.submit(record.sessionId, null, `${baseRequestId}:retry${streak}`, { origin: "agent", mode: "continue" }).catch(() => undefined);
        if (retry) this.deps.activity?.trackRun({ channelId, agentId, sessionId: record.sessionId }, retry.runId);
        return;
      }
    }
    const board = await this.boards.get(channelId, agentId);
    const missing = entries.filter((e) => e.kind === "user_message").filter((e) => {
      const handed = board.handed.find((m) => m.messageId === e.messageId);
      return handed && !handed.answeredAt && !handed.receiptAt;
    });
    if (reportKey) {
      if (status === "completed" && !runs.some(run => run.requestId === `${baseRequestId}:recover`)) {
        const open = await this.unhandledRecoveries(channelId, entries);
        if (open.length) {
          const prompt = `这些事项仍待验：${open.map(item => item.threadId).join("、")}。上一轮尚未作出调度。先查原事项，换一种可用工具或交接给合适的同事；确无可行路径时，汇报待验并在 flow.post.recoveryBlockers 记录实际尝试和具体阻塞。不要重试已经失败的同一方案。`;
          const retry = await this.deps.runtime.submit(sessionId, prompt, `${baseRequestId}:recover`, { origin: "agent", mode: "turn" }).catch(() => undefined);
          if (retry) {
            this.deps.activity?.trackRun({ channelId, agentId, sessionId }, retry.runId);
            return;
          }
        }
      }
      const replyTo = missing.map((entry) => entry.messageId);
      const refs = settlementReferences(entries);
      const results = await this.voiceResults(channelId, refs);
      const evidence = refs.filter((ref) => results(ref.threadId, ref.runId!));
      const current = await this.latestVerifiedResults(channelId, [...new Set(evidence.map(ref => ref.threadId))]);
      const updates = await Promise.all(entries.filter((entry) => entry.kind === "thread_settled").map(async (entry) => {
        const runId = settledRunId(entry);
        const result = entry.threadId && runId ? results(entry.threadId, runId) : undefined;
        if (result && flowResultSupportsCompletion(result) && current.get(result.threadId) !== result.runId)
          return "事项有新的执行或验收要求，当前结果待验。";
        if (entry.settledUpdate && (!hasCompletionClaim(entry.settledUpdate) || (result && flowResultSupportsCompletion(result))))
          return entry.settledUpdate;
        if (!result || !entry.threadId) return "一项执行已经结束，结果待确认。";
        const thread = await this.deps.repo.getThread(channelId, entry.threadId);
        return settledUpdate(thread?.view.title ?? entry.threadId, result, "", thread);
      }));
      const text = settledUpdateOf(updates);
      checkPostShape(text);
      const visibleChannelId = await this.userVisibleChannel(channelId, agentId);
      const posted = await this.appendSettlementReport(visibleChannelId, {
        type: "message.posted",
        actor: { kind: "agent", agentId },
        payload: { messageId: reportKey, text, ...(replyTo.length ? { replyTo } : {}), ...(evidence.length ? { evidence } : {}) },
        idempotencyKey: reportKey,
      });
      if (posted && replyTo.length) await this.boards.markAnswered(channelId, agentId, replyTo, this.now());
      return;
    }
    if (missing.length) {
      const replyTo = missing.map((m) => m.messageId);
      const repliedColleague = this.toldColleague.delete(runId);
      const pendingDispatch = !repliedColleague && (await this.markerOf(sessionId))?.dispatchOnly && await this.awaitsDispatch(channelId, agentId, missing);
      if (pendingDispatch && status === "completed" && !runs.some((run) => run.requestId === `${baseRequestId}:dispatch`)) {
        const retry = await this.deps.runtime.submit(sessionId, "这项工作还没有交代出去。用 peer.tell 把目标、范围和验收发给具备相应能力的同事（需要答复用 peer.ask），同事会自己开事项；再向用户回复。", `${baseRequestId}:dispatch`, { origin: "agent", mode: "turn" }).catch(() => undefined);
        if (retry) {
          this.deps.activity?.trackRun({ channelId, agentId, sessionId }, retry.runId);
          return;
        }
      }
      const text = status === "completed" && !pendingDispatch ? answer?.trim() : undefined;
      const unverifiedCompletion = Boolean(text && hasCompletionClaim(text));
      if (text && !unverifiedCompletion) {
        const note = "\n\n…（其余内容可在成员会话查看）";
        const body = text.length <= FLOW_POST_TEXT_INPUT_MAX_CHARS
          ? text
          : text.slice(0, FLOW_POST_TEXT_INPUT_MAX_CHARS - note.length).replace(/[\uD800-\uDBFF]$/, "") + note;
        const visibleChannelId = await this.userVisibleChannel(channelId, agentId);
        await this.deps.repo.append(visibleChannelId, [{
          type: "message.posted",
          actor: { kind: "agent", agentId },
          payload: {
            messageId: `m_member_${createHash("sha256").update(`${runId}|fallback`).digest("hex").slice(0, 16)}`,
            text: body,
            replyTo,
            authoredBy: { memberSessionId: sessionId, runId },
          },
          idempotencyKey: `member-fallback:${runId}`,
        }]);
        await this.boards.markAnswered(channelId, agentId, replyTo, this.now());
      } else {
        const receipt = pendingDispatch ? `${name} 本次没能把任务交代给同事。` : status === "failed" ? `${name} 这次没能取得结果。`
          : unverifiedCompletion ? `${name} 暂时没有可核实的执行结果。` : `${name} 收到，稍后回复。`;
        await this.systemNote(await this.userVisibleChannel(channelId, agentId), receipt, `receipt:${runId}`, replyTo);
      }
      const ids = new Set(replyTo);
      await this.boards.update(channelId, agentId, (b) => ({ ...b, handed: b.handed.map((m) => (ids.has(m.messageId) ? { ...m, receiptAt: this.now() } : m)) }));
    }
  }

  
  private async appendSettlementReport(channelId: string, draft: FlowAppendDraft): Promise<boolean> {
    try {
      await this.deps.repo.append(channelId, [draft]);
      return true;
    } catch (error) {
      if (error instanceof FlowLedgerError && error.code === "IDEMPOTENCY_CONFLICT") return false;
      throw error;
    }
  }

  private async systemNote(
    channelId: string,
    text: string,
    key: string,
    replyTo?: string[],
    ask?: FlowChoiceQuestion[],
    dest?: { threadId?: string; fromAgentId?: string; projectId?: string; homeId?: string; workId?: string },
  ): Promise<void> {
    await this.deps.repo.append(channelId, [{
      type: "message.posted",
      actor: { kind: "system" },
      payload: {
        messageId: `m_sys_${createHash("sha256").update(key).digest("hex").slice(0, 16)}`,
        text,
        ...(replyTo?.length ? { replyTo } : {}),
        ...(ask?.length ? { ask } : {}),
        ...(dest?.threadId ? { threadId: dest.threadId } : {}),
        ...(dest?.fromAgentId ? { fromAgentId: dest.fromAgentId } : {}),
      },
      idempotencyKey: `sys:${key}`,
    }]);
  }

  
  async escalate(channelId: string, text: string, key: string, dest?: { threadId?: string; fromAgentId?: string }): Promise<void> {
    const ask: FlowChoiceQuestion[] = [{ id: "decision", label: text, type: "textarea", required: true }];
    let fromAgentId = dest?.fromAgentId;
    const threadId = dest?.threadId;
    if (!fromAgentId && threadId) {
      const record = await this.deps.repo.getThread(channelId, threadId).catch(() => null);
      fromAgentId = record?.view.ownerAgentId;
    }
    const destWrite = {
      ...(threadId ? { threadId } : {}),
      ...(fromAgentId ? { fromAgentId } : {}),
    };
    await this.systemNote(channelId, text, key, undefined, ask, destWrite);
    if (fromAgentId) {
      const messageId = `m_sys_${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
      await this.postAskCard(channelId, fromAgentId, messageId, ask, destWrite);
    }
  }

  

  private async markerOf(sessionId: string): Promise<Marker | null> {
    const marker = await this.deps.runtime.readMarker?.(sessionId).catch(() => null);
    if (!marker || typeof marker !== "object") return null;
    const m = marker as Record<string, unknown>;
    if (typeof m.channelId !== "string") return null;
    return {
      channelId: m.channelId,
      dispatchOnly: m.dispatchOnly === true,
      ...(typeof m.role === "string" ? { role: m.role } : {}),
      ...(typeof m.agentId === "string" ? { agentId: m.agentId } : {}),
      ...(typeof m.threadId === "string" ? { threadId: m.threadId } : {}),
      ...(typeof m.epoch === "number" ? { epoch: m.epoch } : {}),
      ...(Array.isArray(m.requiredChecks) ? { requiredChecks: strs(m.requiredChecks) } : {}),
    };
  }

  
  async executorSetup(
    channelId: string,
    record: Pick<FlowThreadRecord, "view" | "assembly">,
    owner: FlowMember,
    options: {
      assembly?: ReturnType<typeof flowAssemblyForExecutor>;
      policy?: ReturnType<typeof flowUnitPolicyForMember>;
      availableModels?: readonly FlowUnitModelOption[];
    } = {},
  ): Promise<FlowExecutorSetup> {
    const channel = await this.channel(channelId);
    
    
    const skills = [...new Set(owner.skillIds ?? [])].slice(0, 20);
    const mcp = [...new Set(owner.mcpServerIds ?? [])].slice(0, 32);
    const sourceText = record.view.brief || record.view.title || "";
    const assembly = options.assembly ?? record.assembly ?? flowAssemblyForExecutor(flowAssemblyFromText(sourceText));
    
    
    const mode = resolveFlowThreadMode(owner, record.view.mode);
    const policy = options.policy ?? flowUnitPolicyForMember(owner, {
      assembly,
      routeMode: record.view.mode,
      availableModels: options.availableModels ?? await this.availableUnitModels(record.view.projectId),
    });
    const sessionConfig = {
      ...sessionConfigOf(owner, mode, policy),
      ...(skills.length ? { skillIds: skills } : {}),
      ...(mcp.length ? { mcpServerIds: mcp } : {}),
    };
    return {
      profileId: owner.profileId ?? this.deps.defaultProfileId,
      marker: {
        role: "executor",
        channelKind: channel.kind,
        channelName: channel.name,
        memberName: owner.name,
        assembly,
      },
      sessionConfig,
    };
  }

  private async availableUnitModels(projectId: string): Promise<FlowUnitModelOption[]> {
    try {
      const options = await subagentModelOptions(projectId);
      return options.map((option) => ({ ref: option.ref, providerId: option.providerId, modelId: option.modelId }));
    } catch {
      return [];
    }
  }

  private async preferredAssignee(channelId: string, agentId: string, chosen: FlowMemberInboxItem[], to?: FlowPeerTarget) {
    const user = chosen.filter((entry) => entry.kind === "user_message" || entry.scheduled);
    const named = [...new Set(user.flatMap((entry) => entry.assigneeAgentIds ?? []))];
    const book = await this.rules.read(channelId, agentId);
    let preferred = named.length === 1 ? named[0] : undefined;
    if (named.length > 1) {
      if (!to || !("agentId" in to) || !named.includes(to.agentId))
        throw new FlowAgentToolError(`请在用户点名的同事中选择该事项的负责人：${named.join("、")}`, "VALIDATION");
      preferred = to.agentId;
    }
    if (!named.length) {
      preferred = ruleAssignee(book, user.map((entry) => entry.text));
      if (preferred && to && "agentId" in to && to.agentId !== preferred) {
        const nominee = await this.lookupMemberAnywhere(to.agentId);
        if (nominee && user.some((entry) => !entry.mentionAgentIds?.includes(nominee.agentId)
            && (entry.text.includes(nominee.name) || entry.text.includes(nominee.agentId))))
          preferred = nominee.agentId;
      }
    }
    return preferred;
  }

  private async executionDestination(work: FlowWorkRecord, projectId: string, swarm = false) {
    const { channelId, ownerAgentId: agentId } = work;
    if (work.execution) return work.execution;
    if (work.threadId) return { channelId, agentId };
    const member = (await this.deps.repo.ledger.listMembers(channelId)).find((m) => m.agentId === agentId);
    
    
    
    if (coordinatesExecution(member))
      throw new FlowAgentToolError("这项工作不该由你自己做：用 peer.tell 把目标、范围和验收发给具备相应能力的同事（需要答复用 peer.ask），同事会自己开事项。", "VALIDATION");
    if (swarm && flowMemberMode(member) === "goal") throw new FlowAgentToolError(FLOW_SWARM_PIN_CONFLICT, "VALIDATION");
    return this.works.reserveExecution(channelId, work.workId, agentId, { channelId, agentId });
  }

  
  async startThread(input: {
    channelId: string;
    agentId: string;
    runId: string;
    title: string;
    brief: string;
    clarification?: FlowClarificationInput;
    projectId?: string;
    
    workRef?: string;
    focus?: string;
    batch?: FlowMemberInboxItem[];
    swarm?: boolean;
    mode?: string;
    model?: string;
    reasoningEffort?: string;
  }): Promise<FlowThread & { policy?: { mode: string; model?: string; reasoningEffort?: string; explanations: string[] } }> {
    const sourceChannelId = input.channelId;
    const requester = input.agentId;
    const title = flowThreadTitle(input.title);
    const scope = input.brief.trim();
    if (!scope) throw new FlowAgentToolError("brief 不能为空：写清楚要执行者做什么。", "VALIDATION");
    const clarification = input.clarification;
    if (clarification?.confirmReason || (clarification?.candidateProblems?.length ?? 0) >= 2)
      throw new FlowAgentToolError("这项工作还有须由用户确认的问题。先用 flow.post 的 ask 提问，收到答复后再交代给同事。", "VALIDATION");
    if (clarification && (!clarification.sharpenedPrompt || !clarification.acceptanceCriteria?.length))
      throw new FlowAgentToolError("clarification 需要 sharpenedPrompt 和至少一条可验证的 acceptanceCriteria。", "VALIDATION");
    const brief = clarification ? [
      scope,
      `目标：${clarification.goal}`,
      `问题：${clarification.problem}`,
      clarification.sharpenedPrompt,
      ...(clarification.assumptions ?? []).map((item) => `待验证的假设：${item}`),
      ...(clarification.uncertainties ?? []).map((item) => `待查证：${item}`),
      ...(clarification.acceptanceCriteria ?? []).map((item) => `验收：${item}`),
    ].filter(Boolean).join("\n") : scope;
    if (brief.length > 8000)
      throw new FlowAgentToolError("brief 和澄清结果合计不能超过 8000 字，请缩短任务说明。", "VALIDATION");
    const batch = input.batch ?? [];
    const actionable = batch.filter(canStartFrom);
    const refs = [...new Set(actionable.flatMap((entry) => entry.workId ? [entry.workId] : []))];
    const selectedRef = input.workRef ?? (refs.length === 1 ? refs[0] : undefined);
    const matching = selectedRef ? batch.filter((entry) => entry.workId === selectedRef) : batch;
    const selected = matching.length || refs.length ? matching : batch;
    if (selected.some(entry => entry.needsHandoff))
      throw new FlowAgentToolError("请用 thread.handoff 交接已有事项。", "VALIDATION");
    if (selected.length && !selected.some(canStartFrom)) {
      const takeover = selected.find((entry) => entry.respondOnly);
      if (takeover) throw new FlowAgentToolError(
        `这件事已由 ${takeover.takenBy ?? "其他成员"} 接手；你可以在群里回应，或用 thread.inspect 查看。`,
        "ALREADY_OWNED",
      );
      throw new FlowAgentToolError("这些收件箱条目有各自的回复、补充或交接操作，不能用来开新事项。", "FORBIDDEN");
    }
    if (!input.workRef && refs.length > 1)
      throw new FlowAgentToolError("本轮有多件事：thread.start 需要带上对应的 workRef。", "VALIDATION");
    const chosen = selected.filter(canStartFrom);
    const sources = [...new Set(chosen.flatMap((entry) =>
      entry.kind === "user_message" || entry.kind === "mention" || entry.kind === "notice" || entry.scheduled
        ? [entry.sourceMessageId ?? entry.messageId] : [],
    ))];
    const derived = sources.length ? flowWorkId(sourceChannelId, sources, input.focus) : undefined;
    if (input.workRef && !refs.includes(input.workRef) && (refs.length || input.workRef !== derived))
      throw new FlowAgentToolError("workRef 不属于本轮可开事项的条目。", "VALIDATION");
    const workId = selectedRef ?? derived ??
      createHash("sha256").update(`${sourceChannelId}|${requester}|${input.runId}|${title}`).digest("hex").slice(0, 24);
    const inherited = [...chosen].reverse().find((entry) => entry.projectId)?.projectId;
    const focus = chosen.find((entry) => entry.focus)?.focus ?? (refs.length ? undefined : input.focus);
    const claim = await this.works.claim({
      channelId: sourceChannelId, workId, agentId: requester,
      ...(sources.length ? { messageIds: sources } : {}),
      ...(focus ? { focus } : {}),
      ...(inherited ? { projectId: inherited } : {}),
    });
    if (!claim.ok) {
      const members = await this.deps.repo.ledger.listMembers(sourceChannelId);
      const owner = members.find((m) => m.agentId === claim.work.ownerAgentId);
      const where = claim.work.threadId ? `（事项 ${claim.work.threadId}）` : "";
      throw new FlowAgentToolError(
        `这件事已由 ${owner?.name ?? claim.work.ownerAgentId} 接手${where}；你可以在群里回应，或用 thread.inspect 查看。`,
        "ALREADY_OWNED",
      );
    }
    const sourceChannel = await this.channel(sourceChannelId);
    const projectId = claim.work.projectId ?? inherited ?? (input.projectId?.trim() || sourceChannel.projectId);
    const swarm = input.swarm === true || chosen.some((entry) => entry.kind === "user_message" && flowRequestsSwarm(entry.text));
    const { channelId, agentId } = await this.executionDestination(claim.work, projectId, swarm);
    const delegated = agentId !== requester;
    let threadId = claim.work.threadId ?? `t_${workId.slice(0, 16)}`;
    let existing = await this.deps.repo.getThread(channelId, threadId);
    if (!delegated && !existing && !claim.work.threadId) {
      
      const legacyKey = createHash("sha256").update(`${channelId}|${agentId}|${input.runId}|${title}`).digest("hex").slice(0, 24);
      const legacy = await this.deps.repo.getThread(channelId, `t_${legacyKey.slice(0, 16)}`);
      if (legacy) {
        threadId = legacy.view.id;
        existing = legacy;
        await this.works.bindThread(channelId, workId, threadId);
      }
    }
    let startedPolicy: ReturnType<typeof flowUnitPolicyForMember> | undefined;
    if (!existing || !claim.work.threadId && threadId === `t_${workId.slice(0, 16)}`) {
      const members = await this.deps.repo.ledger.listMembers(channelId);
      const owner = members.find((m) => m.agentId === agentId);
      if (!owner) throw new FlowAgentToolError("你不在这个群里。", "FORBIDDEN");
      const at = this.now();
      if (projectId !== sourceChannel.projectId && this.deps.workspaceDir && !this.deps.workspaceDir(projectId))
        throw new FlowAgentToolError(
          `工作区 ${this.deps.workspaceName?.(projectId) ?? projectId} 不可用：换一个工作区再开事项，或先用 flow.post 的 ask 卡片问用户。`,
          "VALIDATION",
        );
      const evidence = await this.executorSourceMail(sourceChannelId, claim.work.messageIds, chosen, projectId, sourceChannel.projectId);
      const initialCriteria = clarification?.acceptanceCriteria?.length
        ? clarification.acceptanceCriteria : writtenCriteria([scope, ...evidence.map(item => item.text)].join("\n"), true);
      const acceptance = namedCriteria(initialCriteria);
      const files = uniqueMailAttachments(evidence);
      const sourceText = focus ? brief : [brief, ...evidence.map((item) => item.text)].filter((item) => item.trim()).join("\n");
      const assembly = flowAssemblyForExecutor(flowAssemblyFromText(sourceText, focus ? { multiUnit: false } : {}), swarm);
      const availableModels = await this.availableUnitModels(projectId);
      const policy = startedPolicy = flowUnitPolicyForMember(owner, {
        assembly,
        routeMode: claim.work.mode ?? chosen.find((entry) => entry.routeMode)?.routeMode,
        requestedMode: input.mode,
        requestedModel: input.model,
        requestedEffort: input.reasoningEffort,
        availableModels,
      });
      if (policy.error) throw new FlowAgentToolError(policy.error, "VALIDATION");
      const view: FlowThread = {
        id: threadId, channelId, projectId, ownerAgentId: agentId,
        rootSessionId: `${FLOW_SESSION_ID_PREFIX}${workId}`,
        title, brief: clip(brief, 400), status: "running",
        mode: policy.mode,
        sessionChain: [{ sessionId: `${FLOW_SESSION_ID_PREFIX}${workId}`, reason: "start", state: "active", at }],
        revision: 1, createdAt: at, updatedAt: at,
      };
      const setup = await this.executorSetup(channelId, { view }, owner, { assembly, policy, availableModels });
      existing ??= await this.deps.repo.createThread(channelId, {
        view, publishedRevision: 0, projectId, profileId: setup.profileId,
        acceptance,
        prompt: brief, ...(files.length ? { attachments: files } : {}),
        sessionConfig: setup.sessionConfig, sessionCreated: false, appliedKeys: [],
        workId,
        assembly,
        memberAgent: {
          ...(delegated ? { requestedBy: { channelId: sourceChannelId, agentId: requester } } :
            coordinatesExecution(owner) ? { selfAssignedByUser: true } : {}),
          firstOwner: agentId,
          executorKey: memberExecutorKey(owner), marker: setup.marker,
          continuations: 0, settledRuns: [], interventions: [],
        },
      });
      await this.deps.mailbox.enqueue(channelId, threadId, [{
        origin: "agent", messageId: `brief_${threadId}`, text: [existing.prompt, acceptanceInstructions(existing.acceptance ?? [])].filter(Boolean).join("\n"), at: existing.view.createdAt,
        ...(claim.work.focus ? { focus: claim.work.focus } : {}),
      }, ...evidence]);
      if (channelId !== sourceChannelId)
        await this.works.linkDelegatedThread(sourceChannelId, threadId, channelId);
      await this.works.bindThread(sourceChannelId, workId, threadId);
    }
    await this.deps.reconciler.reconcileThread(channelId, threadId);
    const view = (await this.deps.repo.getThread(channelId, threadId))!.view;
    if (!startedPolicy) return view;
    return {
      ...view,
      policy: {
        mode: startedPolicy.mode,
        ...(startedPolicy.model ? { model: startedPolicy.model } : {}),
        ...(startedPolicy.reasoningEffort ? { reasoningEffort: startedPolicy.reasoningEffort } : {}),
        explanations: startedPolicy.explanations,
      },
    };
  }

  
  private async executorSourceMail(
    channelId: string,
    sourceIds: readonly string[],
    entries: FlowMemberInboxItem[],
    projectId: string,
    channelProjectId: string,
  ): Promise<Array<Omit<FlowMailItem, "index">>> {
    const entriesById = new Map(entries.filter((entry) => entry.kind === "user_message")
      .map((entry) => [entry.sourceMessageId ?? entry.messageId, entry]));
    
    
    const posted = await findPostedMessages(this.deps.repo.ledger, channelId, sourceIds.filter((id) => !entriesById.get(id)?.deliveryKey));
    const postedById = new Map(posted.map((event) => [event.payload.messageId, event]));
    return sourceIds.flatMap((id): Array<Omit<FlowMailItem, "index">> => {
      const event = postedById.get(id);
      const entry = entriesById.get(id);
      if (event && event.actor.kind !== "user") return [];
      if (!event && !entry) return [];
      return [{
        origin: "agent",
        messageId: id,
        sourceUserMessageId: id,
        text: event?.payload.text ?? entry!.text,
        at: event?.at ?? entry!.at,
        ...(entry?.threadId && entry.focus ? { focus: entry.focus } : {}),
        ...flowAttachmentEvidence(event ? event.payload.attachments : entry!.attachments, projectId, channelProjectId),
      }];
    }).sort((a, b) => a.at.localeCompare(b.at) ||
      (postedById.get(a.messageId)?.seq ?? 0) - (postedById.get(b.messageId)?.seq ?? 0) ||
      (entriesById.get(a.messageId)?.index ?? 0) - (entriesById.get(b.messageId)?.index ?? 0));
  }

  



  async afterThreadReconciled(channelId: string, threadId: string): Promise<void> {
    const record = await this.deps.repo.getThread(channelId, threadId);
    if (!record?.memberAgent) return;
    const sessionId = record.view.rootSessionId;
    const session = await this.deps.runtime.getSession(sessionId);
    if (!session) return;
    
    if ((record.view.sessionChain ?? []).some((l) => l.sessionId === sessionId && l.state === "preparing"))
      await this.deps.repo.updateThread(channelId, threadId, (r) => ({
        ...r,
        view: { ...r.view, sessionChain: (r.view.sessionChain ?? []).map((l) => (l.sessionId === sessionId ? { ...l, state: "active" as const } : l)), revision: r.view.revision + 1, updatedAt: this.now() },
        memberAgent: { ...r.memberAgent!, continuationAttempts: 0 },
      }));
    const runs = await this.deps.runtime.listRuns(sessionId);
    const owner = record.view.ownerAgentId;
    
    const user = runs.filter((r) => r.requestId && !r.requestId.startsWith("flow") && !r.requestId.startsWith("super-parent-wake:") && !record.memberAgent!.interventions.includes(r.runId));
    for (const run of user) {
      await this.deps.repo.updateThread(channelId, threadId, (r) => r.memberAgent!.interventions.includes(run.runId) ? undefined : ({
        ...r,
        view: { ...r.view, userIntervened: true, revision: r.view.revision + 1, updatedAt: this.now() },
        memberAgent: { ...r.memberAgent!, interventions: [...r.memberAgent!.interventions, run.runId].slice(-50) },
      }));
      await this.inbox.enqueue(channelId, owner, [{
        kind: "user_intervened", messageId: `intervened_${run.runId}`, threadId, at: this.now(),
        text: `用户在 Work 里直接给事项「${record.view.title}」的执行会话发了消息。`,
      }]);
      this.wake(channelId, owner);
    }
    await this.deps.repo.publishThread(channelId, threadId);
    const latest = runs[0];
    if (!latest || ACTIVE.has(session.status ?? "")) {
      if (session.status === "waiting_permission") await this.reportBlocked(channelId, record, `wait:${latest?.runId}`, "在等待审批", true);
      return;
    }
    if (session.swarm === "running" || record.memberAgent.settledRuns.includes(latest.runId)) return;
    if (latest.status === "completed" || latest.status === "failed") await this.settleRun(channelId, record, latest.runId, latest.status);
    else if (["interrupted", "cancelled", "paused"].includes(session.status ?? "")) await this.reportBlocked(channelId, record, `stop:${latest.runId}`, "被停止了", false);
  }

  private async reportBlocked(channelId: string, record: FlowThreadRecord, key: string, what: string, approvalWait: boolean): Promise<void> {
    if (approvalWait && Date.now() - Date.parse(record.view.updatedAt) < FLOW_APPROVAL_BLOCK_MS) return;
    const ownerChannel = record.memberAgent?.ownerDirectChannelId ?? channelId;
    const notice = {
      kind: "thread_blocked" as const, projectId: record.view.projectId, messageId: `blocked_${record.view.id}_${key}`, threadId: record.view.id, at: this.now(),
      replyOnly: true,
      text: `事项「${record.view.title}」${what}。${record.view.reason ? `原因：${record.view.reason}` : ""}等待用户继续或处理审批。`,
    };
    const requester = record.memberAgent?.requestedBy;
    if (!requester || !record.memberAgent?.ownerDirectChannelId) {
      await this.inbox.enqueue(ownerChannel, record.view.ownerAgentId, [notice]);
      this.wake(ownerChannel, record.view.ownerAgentId);
    }
    if (requester && (requester.channelId !== ownerChannel || requester.agentId !== record.view.ownerAgentId)) {
      await this.inbox.enqueue(requester.channelId, requester.agentId, [notice]);
      this.wake(requester.channelId, requester.agentId);
    }
  }

  private async settleRun(channelId: string, record: FlowThreadRecord, runId: string, status: string): Promise<void> {
    const threadId = record.view.id;
    const at = this.now();
    let result = await this.results.get(channelId, threadId, runId);
    
    if (!result) result = await this.results.put(channelId, runSettledResult({ threadId, runId, sessionId: record.view.rootSessionId, at, status }));
    const finalResult = withCurrentAcceptance(record, settledResult(result, status));
    if (finalResult !== result) result = await this.results.put(channelId, finalResult);
    const changes = await this.deps.runtime.readChanges?.(record.view.rootSessionId).catch(() => []) ?? [];
    const claimed = await this.deps.repo.updateThread(channelId, threadId, (r) => {
      if (r.memberAgent!.settledRuns.includes(runId)) return undefined;
      return {
        ...r,
        view: { ...r.view, latestOutcome: result!.outcome, revision: r.view.revision + 1, updatedAt: at },
        memberAgent: { ...r.memberAgent!, settledRuns: [...r.memberAgent!.settledRuns, runId].slice(-100) },
      };
    });
    if (!claimed || claimed.memberAgent!.settledRuns.at(-1) !== runId) return;
    await this.deps.repo.publishThread(channelId, threadId);
    const owner = record.view.ownerAgentId;
    const all = await this.results.list(channelId, threadId);
    const recoverable = !claimed.view.userIntervened && !claimed.view.closedAt &&
      ["blocked", "failed", "partial"].includes(result.outcome);
    const requester = record.memberAgent?.requestedBy;
    let nextStage = "";
    if (!record.assembly?.swarm && !claimed.view.userIntervened && result.outcome !== "unknown") {
      
      
      
      
      const trigger = continuationTrigger({ contextRatio: await this.deps.runtime.contextRatio?.(record.view.rootSessionId).catch(() => null), results: all });
      if (trigger) {
        const continued = await this.handoff.continueSession(channelId, threadId, trigger).catch((error) => {
          this.deps.onError?.(`continue ${threadId}`, error);
          return false;
        });
        if (continued) nextStage = "还在继续处理";
      }
    }
    await this.boards.update(channelId, owner, (b) => (b.waits.some((w) => w.threadIds.includes(threadId)) ? { ...b, waits: b.waits.filter((w) => !w.threadIds.includes(threadId)) } : undefined));
    const ownerChannel = record.memberAgent?.ownerDirectChannelId ?? channelId;
    if (!requester || !record.memberAgent?.ownerDirectChannelId) {
      await this.inbox.enqueue(ownerChannel, owner, [{
        ...(recoverable && !nextStage && !requester ? { recoverWork: true } : {}),
        kind: "thread_settled", projectId: record.view.projectId, messageId: `settled_${threadId}_${runId}`, threadId, at, settledRunId: runId,
        text: [FLOW_MEMBER_RESULT_VOICE_HINT, `「${record.view.title}」`, describeResult(result, changes.length), nextStage].filter(Boolean).join("\n"),
        settledUpdate: settledUpdate(record.view.title, result, nextStage, record),
      }]);
      this.wake(ownerChannel, owner);
    }
    if (requester && (requester.channelId !== channelId || requester.agentId !== owner)) {
      await this.inbox.enqueue(requester.channelId, requester.agentId, [{
        ...(recoverable && !nextStage ? { recoverWork: true } : {}),
        kind: "thread_settled", threadId, settledRunId: runId, fromAgentId: owner, projectId: record.view.projectId,
        settledUpdate: settledUpdate(record.view.title, result, nextStage, record),
        messageId: `delegated_${threadId}_${runId}`, at,
        text: [`同事交回了事项 ${threadId} 的结果：${settledUpdate(record.view.title, result, nextStage, record)}`, recoverable ? describeResult(result, changes.length) : ""].filter(Boolean).join("\n"),
      }]);
      this.wake(requester.channelId, requester.agentId);
    }
  }

  

  async board(channelId: string, agentId: string): Promise<FlowMemberBoard> {
    return this.boards.view(channelId, agentId);
  }

  
  async inspect(channelId: string, threadId: string): Promise<Record<string, unknown>> {
    channelId = await this.works.delegatedChannel(channelId, threadId) ?? channelId;
    const record = await this.deps.repo.getThread(channelId, threadId);
    if (!record) throw new FlowAgentToolError(`事项 ${threadId} 不在本群。`, "NOT_FOUND");
    const sessionId = record.view.rootSessionId;
    const [steps, calls, changes, latest, members] = await Promise.all([
      this.deps.runtime.readSteps(sessionId).catch(() => []),
      this.deps.runtime.readToolCalls(sessionId).catch(() => []),
      this.deps.runtime.readChanges?.(sessionId).catch(() => []) ?? Promise.resolve([]),
      this.results.latest(channelId, threadId),
      this.deps.repo.ledger.listMembers(channelId),
    ]);
    const activity = projectActivity(calls, 8);
    const name = (id: string) => members.find((m) => m.agentId === id)?.name ?? id;
    return {
      threadId, title: record.view.title, brief: record.view.brief, status: record.view.status,
      ...(record.acceptance?.length ? { acceptance: record.acceptance } : {}),
      owner: name(record.view.ownerAgentId),
      ...(record.view.closedAt ? { closedAt: record.view.closedAt } : {}),
      ...(record.view.userIntervened ? { userIntervened: true } : {}),
      todo: steps,
      activity: { counts: activity.counts, recent: activity.points.map((p) => ({ kind: p.kind, text: p.text, state: p.state })) },
      changes: { files: changes.length, added: changes.reduce((n, c) => n + c.added, 0), deleted: changes.reduce((n, c) => n + c.deleted, 0), paths: changes.slice(0, 20).map((c) => c.path) },
      ...(latest ? {
        latestResult: latest,
        recoveryBlocker: await this.deps.repo.read(channelId, recoveryBlockerKey(threadId, latest.runId)) ?? undefined,
      } : {}),
      sessionChain: record.view.sessionChain ?? [{ sessionId, reason: "start", state: "active" }],
      handoffs: (record.view.handoffs ?? []).map((h) => ({ ...h, from: name(h.from), to: name(h.to) })),
    };
  }

  private async threadDigest(channelId: string, threadId: string): Promise<string | null> {
    try {
      return clip(JSON.stringify(await this.inspect(channelId, threadId)), 2400);
    } catch {
      return null;
    }
  }

  

  private async registerWait(channelId: string, agentId: string, threadIds: string[], args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const nowMs = Date.parse(this.now());
    const intervalSec = clampWaitTickSec(Number(args.timeoutSec) || 600);
    const predicate = typeof args.predicate === "string" ? args.predicate.trim().slice(0, THREAD_WAIT_PREDICATE_MAX) : "";
    const hasDeadline = predicate || Number(args.deadlineSec) > 0;
    const deadlineSec = hasDeadline
      ? clampWaitDeadlineSec(Number(args.deadlineSec) || THREAD_WAIT_DEADLINE_SEC_DEFAULT)
      : undefined;
    const until = new Date(nowMs + intervalSec * 1000).toISOString();
    const deadlineAt = deadlineSec !== undefined ? new Date(nowMs + deadlineSec * 1000).toISOString() : undefined;
    const wait: FlowThreadWait = {
      key: threadWaitKey(threadIds),
      threadIds,
      until: deadlineAt && Date.parse(deadlineAt) < Date.parse(until) ? deadlineAt : until,
      ...(predicate ? { predicate } : {}),
      ...(deadlineAt ? { deadlineAt, intervalSec } : {}),
      evidenceKey: await this.waitEvidenceFingerprint(channelId, threadIds),
    };
    const board = await this.boards.update(channelId, agentId, (board) => {
      if (board.waits.some((item) => item.key === wait.key && item.pausedAt)) return undefined;
      const waits = [...board.waits.filter((item) => item.key !== wait.key && !item.threadIds.some((id) => threadIds.includes(id))), wait];
      return { ...board, waits };
    });
    const saved = board.waits.find((item) => item.key === wait.key)!;
    return {
      waiting: saved.threadIds, until: saved.until, enabled: !saved.pausedAt,
      ...(saved.predicate ? { predicate: saved.predicate } : {}),
      ...(saved.deadlineAt ? { deadlineAt: saved.deadlineAt, intervalSec: saved.intervalSec, periodic: true } : {}),
    };
  }

  async setScheduleEnabled(directId: string, source: string, key: string, enabled: boolean) {
    const channel = await this.channel(directId);
    const [member] = await this.deps.repo.ledger.listMembers(directId);
    if (channel.kind !== "direct" || !member) throw new FlowAgentToolError("请从 Bot 单聊操作定时任务。", "FORBIDDEN");
    if (source !== directId) {
      const room = await this.channel(source);
      const members = await this.deps.repo.ledger.listMembers(source);
      if (room.kind === "direct" || !members.some((m) => m.agentId === member.agentId))
        throw new FlowAgentToolError("此 Bot 无法管理该任务。", "FORBIDDEN");
    }
    await this.schedules.setEnabled(source, member.agentId, key, enabled);
    return memberSchedulesEvent(this.deps.repo.ledger, source, member.agentId, directId);
  }

  private async waitEvidenceFingerprint(channelId: string, threadIds: readonly string[]): Promise<string> {
    const map = await this.waitEvidenceFingerprints(channelId, [{ key: "_", threadIds: [...threadIds], until: "" }]);
    return map.get("_") ?? waitEvidenceKey([]);
  }

  private async waitEvidenceFingerprints(channelId: string, waits: FlowThreadWait[]): Promise<Map<string, string>> {
    const ids = [...new Set(waits.flatMap((wait) => wait.threadIds))];
    const rows = await Promise.all(ids.map(async (threadId) => {
      const [record, latest] = await Promise.all([
        this.deps.repo.getThread(channelId, threadId),
        this.results.latest(channelId, threadId),
      ]);
      return {
        threadId,
        status: record?.view.status ?? "missing",
        updatedAt: record?.view.updatedAt,
        closedAt: record?.view.closedAt,
        latest: latest
          ? {
              runId: latest.runId,
              outcome: latest.outcome,
              at: latest.at,
              checks: latest.checks.map((check) => ({ id: check.id, status: check.status })),
              ...(latest.unpassedChecks ? { unpassedChecks: latest.unpassedChecks } : {}),
              ...(latest.missingChecks ? { missingChecks: latest.missingChecks } : {}),
            }
          : null,
      };
    }));
    const byId = new Map(rows.map((row) => [row.threadId, row]));
    return new Map(waits.map((wait) => [wait.key, waitEvidenceKey(wait.threadIds.map((id) => byId.get(id) ?? { threadId: id, status: "missing" }))]));
  }

  

  
  async sweep(channels: FlowChannel[], interval = FLOW_RECONCILE_INTERVAL_MS): Promise<Map<string, number>> {
    const nowMs = Date.parse(this.now());
    const nextChecks = new Map<string, number>();
    for (const channel of channels) {
      let next = Infinity;
      try {
        await this.peer.expire(channel.id, nowMs);
        await this.handoff.expire(channel.id, nowMs);
        const members = await this.deps.repo.ledger.listMembers(channel.id);
        for (const member of members) {
          let board = await this.boards.get(channel.id, member.agentId);
          if (board.waits.length || board.pendingTimers?.length) {
            const observed = board.waits.filter((w) => !w.scheduled && !w.pausedAt);
            const fingerprints = await this.waitEvidenceFingerprints(channel.id, observed);
            board = await this.schedules.tick(channel.id, member.agentId, board, nowMs, fingerprints);
          }
          for (const wait of board.waits) {
            if (!wait.pausedAt) next = Math.min(next, Date.parse(wait.until) || Infinity, wait.scheduled ? Infinity : nowMs + interval);
          }
          for (const request of board.outgoing) {
            if (request.state === "open") next = Math.min(next, Date.parse(request.deadlineAt) || Infinity);
          }
          const sessionRecord = await this.sessions.get(channel.id, member.agentId);
          if (sessionRecord) {
            this.bySession.set(sessionRecord.sessionId, { channelId: channel.id, agentId: member.agentId });
            if (await this.onMemberSession(sessionRecord.sessionId)) next = Math.min(next, nowMs + interval);
          }
          
          
          
          
          const inbox = await this.inbox.get(channel.id, member.agentId);
          if (inbox.blocked)
            this.deps.activity?.settle(channel.id, member.agentId);
          else if (inbox.inflight || inbox.entries.some((entry) => entry.index > inbox.deliveredThrough)) next = Math.min(next, nowMs + interval);
          this.wake(channel.id, member.agentId);
        }
        
        const present = new Set(members.map((m) => m.agentId));
        for (const record of await this.deps.repo.listThreads(channel.id)) {
          const offer = record.view.handoffs?.find((handoff) => handoff.state === "offered");
          if (offer) next = Math.min(next, (Date.parse(offer.at) || Infinity) + FLOW_HANDOFF_EXPIRE_MS);
          if (!record.memberAgent || present.has(record.view.ownerAgentId) || record.view.closedAt) continue;
          if (!UNFINISHED.has(record.view.status) || offer) continue;
          if (record.memberAgent.ownerDirectChannelId && await this.lookupMemberAnywhere(record.view.ownerAgentId)) continue;
          const target = (await this.membersWithCapability(channel.id, "dispatch"))[0] ?? members[0];
          if (!target) continue;
          await this.deps.repo.updateThread(channel.id, record.view.id, (r) => ({ ...r, view: { ...r.view, ownerAgentId: target.agentId, revision: r.view.revision + 1, updatedAt: this.now() } }));
          if (record.workId) await this.works.transfer(channel.id, record.workId, target.agentId);
          await this.deps.repo.publishThread(channel.id, record.view.id);
          await this.inbox.enqueue(channel.id, target.agentId, [{
            kind: "handoff_offer", messageId: `orphan_${record.view.id}_${record.view.revision}`, threadId: record.view.id, at: this.now(),
            text: `原负责人已离开群，事项「${record.view.title}」交给了你。`,
          }]);
          this.wake(channel.id, target.agentId);
        }
      } catch (error) {
        this.deps.onError?.(`member sweep ${channel.id}`, error);
        next = nowMs + interval;
      }
      if (Number.isFinite(next)) nextChecks.set(channel.id, Math.max(1, next - nowMs));
    }
    return nextChecks;
  }

  

  
  async handleTool(call: FlowAgentToolCall): Promise<Record<string, unknown>> {
    const marker = await this.markerOf(call.sessionId);
    if (!marker) throw new FlowAgentToolError("这个会话不属于 Flow。", "FORBIDDEN");
    const a = call.args;
    if (isFlowBackgroundTool(call.toolId)) {
      try {
        return await this.toolBackground(call, marker, call.toolId);
      } catch (error) {
        if (!(error instanceof BackgroundError)) throw error;
        const code = {
          invalid: "VALIDATION",
          not_found: "NOT_FOUND",
          conflict: "VERSION_CONFLICT",
          limit: "VALIDATION",
          read_only: "UNAVAILABLE",
        } satisfies Record<BackgroundError["code"], FlowLedgerError["code"]>;
        throw new FlowLedgerError(error.message, code[error.code]);
      }
    }
    if (marker.role !== "member" || !marker.agentId) throw new FlowAgentToolError(`${call.toolId} 只有成员会话能用。`, "FORBIDDEN");
    const current = await this.sessions.get(marker.channelId, marker.agentId);
    const me = checkVoiceIdentity({ marker, current: current ? { sessionId: current.sessionId, epoch: current.epoch } : null, sessionId: call.sessionId, runId: call.runId });
    const { channelId, agentId, runId } = me;
    if (call.toolId === "flow.message.read") {
      const members = await this.deps.repo.ledger.listMembers(channelId);
      if (!members.some((member) => member.agentId === agentId)) {
        throw new FlowAgentToolError("只有频道在任成员能读取其中的消息。", "FORBIDDEN");
      }
      return readFlowMessage(this.deps.repo.ledger, channelId, a);
    }
    if (call.toolId === "peer.recruit" || call.toolId === "peer.update") {
      const [run] = await this.deps.runtime.listRuns(call.sessionId);
      if (run?.runId !== runId || !ACTIVE.has(run.status)) throw new FlowAgentToolError("只有当前运行轮能管理成员档案。", "FORBIDDEN");
      const creator = (await this.deps.repo.ledger.listMembers(channelId)).find((member) => member.agentId === agentId);
      if (!creator) throw new FlowAgentToolError("只有频道在任成员能管理成员档案。", "FORBIDDEN");
      if (!this.deps.directory) throw new FlowLedgerError("成员目录不可用。", "UNAVAILABLE");
      if (call.toolId === "peer.update") {
        const parsed = memberUpdateSchema.safeParse(a);
        if (!parsed.success) throw new FlowAgentToolError(parsed.error.message, "VALIDATION");
        const { agentId: targetId = agentId, capabilities, ...changes } = parsed.data;
        const member = await this.deps.directory.patch(targetId, {
          ...changes, ...(capabilities !== undefined ? { capabilities: capabilities ?? undefined } : {}),
        });
        return { agentId: member.agentId, name: member.name, role: member.role, capabilities: member.capabilities ?? [], skillIds: member.skillIds ?? [] };
      }
      const parsed = recruitMembersSchema.safeParse(a);
      if (!parsed.success) throw new FlowAgentToolError(parsed.error.message, "VALIDATION");
      return this.deps.directory.recruit(current?.projectId ?? await this.deps.repo.projectId(channelId), creator, parsed.data);
    }
    const batch = await this.runBatch(channelId, agentId, call.sessionId, runId);
    const hop = hopOfEntries(batch);
    switch (call.toolId) {
      case "flow.post": {
        const repliedIds = strs(a.replyTo);
        
        
        if (marker.dispatchOnly && !this.toldColleague.has(runId) && !questions(a.ask).length && await this.awaitsDispatch(channelId, agentId, batch.filter((e) => !repliedIds.length || repliedIds.includes(e.messageId))))
          throw new FlowAgentToolError(batch.some(e => e.needsHandoff) ? "请先用 thread.handoff 交接已有事项。" : "请先回复用户，或把工作用 peer.tell 交代给同事。缺少执行信息时，用 ask 请用户补充。", "VALIDATION");
        return this.toolPost(channelId, agentId, call.sessionId, runId, a, batch);
      }
      case "thread.start": {
        
        
        if (a.to !== undefined)
          throw new FlowAgentToolError("bot 之间只能互相通信，不能替同事开事项：用 peer.tell 把目标、范围和验收发给同事（需要答复用 peer.ask），同事会自己开事项。", "VALIDATION");
        const clarification = flowClarificationInputSchema.optional().safeParse(a.clarification);
        if (!clarification.success)
          throw new FlowAgentToolError("clarification 的字段格式无效。", "VALIDATION");
        const view = await this.startThread({
          channelId, agentId, runId,
          ...(clarification.data ? { clarification: clarification.data } : {}),
          title: str(a.title) ?? str(a.brief) ?? "新事项", brief: str(a.brief) ?? "",
          ...(str(a.projectId) ? { projectId: str(a.projectId)! } : {}),
          ...(str(a.workRef) ? { workRef: str(a.workRef)! } : {}),
          ...(str(a.focus) ? { focus: str(a.focus)! } : {}),
          ...(a.swarm === true ? { swarm: true } : {}),
          ...(str(a.mode) ? { mode: str(a.mode)! } : {}),
          ...(str(a.model) ? { model: str(a.model)! } : {}),
          ...(str(a.reasoningEffort) ? { reasoningEffort: str(a.reasoningEffort)! } : {}),
          batch,
        });
        return {
          threadId: view.id, title: view.title, status: view.status, ownerAgentId: view.ownerAgentId,
          projectId: view.projectId,
          workspace: this.deps.workspaceName?.(view.projectId) ?? view.projectId,
          ...(view.mode ? { mode: view.mode } : {}),
          ...("policy" in view && view.policy ? {
            model: view.policy.model,
            reasoningEffort: view.policy.reasoningEffort,
            explanations: view.policy.explanations,
          } : {}),
        };
      }
      case "thread.send": return this.toolSend(channelId, agentId, a, batch);
      case "thread.stop": {
        const record = await this.ownedThread(channelId, agentId, str(a.threadId));
        const [latest] = await this.deps.runtime.listRuns(record.view.rootSessionId);
        const result = latest ? await this.results.get(channelId, record.view.id, latest.runId) : null;
        if (pendingAcceptance(record, result).length || result && ["partial", "failed", "blocked"].includes(result.outcome))
          throw new FlowAgentToolError("事项待验。用 thread.send 换可行工具或用 thread.handoff 换人；停止或跳过待验项须由用户决定。", "FORBIDDEN");
        await this.deps.runtime.stop(record.view.rootSessionId, "interrupted", FLOW_USER_STOP_REASON).catch(() => undefined);
        await this.deps.reconciler.reconcileThread(channelId, record.view.id);
        return { threadId: record.view.id, stopped: true };
      }
      case "thread.schedule":
        return this.schedules.create(channelId, agentId, a, batch, current?.projectId ?? await this.deps.repo.projectId(channelId));
      case "thread.wait": {
        const threadIds = strs(a.threadIds);
        if (!threadIds.length) throw new FlowAgentToolError("threadIds 不能为空。", "VALIDATION");
        if (a.cancel === true) {
          await this.boards.update(channelId, agentId, (b) => {
            const waits = b.waits.filter((w) => !w.threadIds.some((id) => threadIds.includes(id)));
            return waits.length === b.waits.length ? undefined : { ...b, waits };
          });
          return { cancelled: threadIds };
        }
        return this.registerWait(channelId, agentId, threadIds, a);
      }
      case "thread.inspect": {
        const threadId = str(a.threadId);
        if (!threadId) throw new FlowAgentToolError("threadId 必填。", "VALIDATION");
        const snapshot = await this.inspect(channelId, threadId);
        const recovery = batch.find(entry => entry.recoverWork && entry.threadId === threadId);
        if (recovery?.settledRunId && (snapshot.latestResult as FlowThreadResult | undefined)?.runId === recovery.settledRunId) {
          const home = await this.works.delegatedChannel(channelId, threadId) ?? channelId;
          await this.deps.repo.mutate<RecoveryReview>(home, recoveryBlockerKey(threadId, recovery.settledRunId), current =>
            current?.inspectedBy === agentId ? undefined : { ...current, inspectedBy: agentId });
        }
        return snapshot;
      }
      case "thread.close": {
        const record = await this.ownedThread(channelId, agentId, str(a.threadId));
        const board = await this.boards.get(channelId, agentId);
        const linked = board.commitments.filter((commitment) => commitment.state === "open" && commitment.threadIds.includes(record.view.id));
        const ids = [...new Set([record.view.id, ...linked.flatMap((commitment) => commitment.threadIds)])];
        const verified = await this.latestVerifiedResults(channelId, ids);
        if (!verified.has(record.view.id))
          throw new FlowAgentToolError("事项待验，当前执行轮及验收清单通过后才能收尾。请继续派工或汇报待验项。", "VALIDATION");
        const at = this.now();
        await this.deps.repo.updateThread(channelId, record.view.id, (r) => {
          if (r.view.closedAt) return undefined;
          if (r.view.revision !== record.view.revision || JSON.stringify(r.acceptance) !== JSON.stringify(record.acceptance))
            throw new FlowAgentToolError("事项已更新，请重新核对当前验收结果。", "VALIDATION");
          return { ...r, view: { ...r.view, closedAt: at, revision: r.view.revision + 1, updatedAt: at } };
        });
        await this.deps.repo.publishThread(channelId, record.view.id);
        await this.boards.update(channelId, agentId, (b) => (b.waits.some((w) => w.threadIds.includes(record.view.id)) ? { ...b, waits: b.waits.filter((w) => !w.threadIds.includes(record.view.id)) } : undefined));
        if (linked.length) await this.boards.update(channelId, agentId, (b) => ({
          ...b,
          commitments: b.commitments.map((commitment) => (
            commitment.state === "open" && commitment.threadIds.includes(record.view.id) && commitment.threadIds.every((id) => verified.has(id))
              ? { ...commitment, state: "done" as const, ...(str(a.note) ? { reason: str(a.note)! } : {}) }
              : commitment
          )),
        }));
        return { threadId: record.view.id, closed: true };
      }
      case "thread.handoff": {
        const threadId = str(a.threadId);
        if (!threadId) throw new FlowAgentToolError("threadId 必填。", "VALIDATION");
        const record = await this.coordinatedThread(channelId, agentId, threadId, batch);
        const updates = batch.filter(entry => entry.needsHandoff && entry.threadId === threadId);
        const to = target(a.to);
        const preferred = updates.length ? await this.preferredAssignee(channelId, agentId, updates, "backTo" in to ? undefined : to) : undefined;
        const handoff = await this.handoff.offer({
          channelId: record.view.channelId, threadId, from: record.view.ownerAgentId,
          recoveryRunId: batch.find(entry => entry.recoverWork && entry.threadId === threadId)?.settledRunId,
          to: preferred ? { agentId: preferred } : to, reason: str(a.reason) ?? "交接", note: str(a.note) ?? "", auto: false,
          ...(updates.length ? { continueSession: false } :
            typeof a.continueSession === "boolean" ? { continueSession: a.continueSession } : {}),
        });
        return handoff ? { handoffId: handoff.id, state: handoff.state, to: handoff.to } : { escalated: true };
      }
      case "thread.handoff.accept": {
        const invited = batch.find(entry => entry.kind === "handoff_offer" && entry.threadId === a.threadId);
        const record = await this.handoff.accept(invited?.executionChannelId ?? channelId, str(a.threadId) ?? "", agentId);
        return { threadId: record.view.id, owner: record.view.ownerAgentId };
      }
      case "thread.handoff.decline": {
        const invited = batch.find(entry => entry.kind === "handoff_offer" && entry.threadId === a.threadId);
        await this.handoff.decline(invited?.executionChannelId ?? channelId, str(a.threadId) ?? "", agentId, str(a.reason) ?? "谢绝");
        return { declined: true };
      }
      case "thread.handoff.withdraw":
        await this.handoff.withdraw(channelId, str(a.threadId) ?? "", agentId);
        return { withdrawn: true };
      case "peer.directory": {
        const query = (str(a.query) ?? "").toLocaleLowerCase();
        const all = await this.colleagues(agentId);
        const matches = all.filter((peer) => [peer.agentId, peer.name, peer.roleName, peer.summary, ...peer.capabilities.flatMap(cap => [cap.id, cap.description])].some((value) => value.toLocaleLowerCase().includes(query)));
        const offset = typeof a.offset === "number" && Number.isSafeInteger(a.offset) ? Math.max(0, a.offset) : 0;
        return { members: matches.slice(offset, offset + 32), ...(offset + 32 < matches.length ? { nextOffset: offset + 32 } : {}) };
      }
      case "peer.rules": {
        if (a.action === "list") return { rules: (await this.rules.read(channelId, agentId)).rules };
        const message = batch.find((entry) => entry.kind === "user_message" && entry.messageId === a.sourceMessageId);
        if (!message) throw new FlowAgentToolError("只能按本轮用户原话更改协作规则。", "FORBIDDEN");
        const ruleId = str(a.ruleId);
        if (a.action !== "save" && a.action !== "forget" || a.action === "forget" && !ruleId)
          throw new FlowAgentToolError("请指定保存或删除的规则。", "VALIDATION");
        if (a.action === "save" && /(?:仅此一次|仅限本次|只限这次|不要记住|不用记住|只(?:有)?这一次|just this once|do not remember)/iu.test(message.text))
          throw new FlowAgentToolError("本次指定只作用于这条消息。", "VALIDATION");
        let assignment;
        if (a.assignment && a.action === "save") {
          const spec = a.assignment as Record<string, unknown>;
          const when = str(spec.when)?.trim();
          const id = str(spec.agentId);
          if (!when || when.length > 128 || !message.text.toLowerCase().includes(when.toLowerCase()) || !id)
            throw new FlowAgentToolError("固定派工需要用户原话中的关键词和负责人。", "VALIDATION");
          const member = await this.lookupMemberAnywhere(id);
          if (!member || !(message.mentionAgentIds?.includes(id) || message.text.includes(member.name) || message.text.includes(id)))
            throw new FlowAgentToolError("固定负责人必须是用户点名的成员。", "VALIDATION");
          assignment = { when, agentId: id };
        }
        const home = (await this.channel(channelId)).kind === "direct" ? channelId : await this.userVisibleChannel(channelId, agentId);
        const rules = await this.rules.change(home, agentId, { channelId, messageId: message.messageId, text: message.text },
          { action: a.action, ruleId, assignment });
        return { rules };
      }
      case "peer.ask":
        this.toldColleague.add(runId);
        return this.peer.ask({
          channelId, from: agentId, to: target(a.to) as FlowPeerTarget, question: str(a.question) ?? "", hop, projectId: current?.projectId ?? await this.deps.repo.projectId(channelId),
          ...(str(a.threadId) ? { threadId: str(a.threadId)! } : {}),
          ...(Number(a.deadlineSec) > 0 ? { deadlineSec: Math.min(86_400, Number(a.deadlineSec)) } : {}),
          ...(str(a.correlationId) ? { correlationId: str(a.correlationId)! } : {}),
        });
      case "peer.peek":
        return this.peer.peek({
          from: agentId, role: "member", to: a.to as { agentId: string },
          ...(str(a.threadId) ? { threadId: str(a.threadId)! } : {}),
        });
      case "peer.reply": {
        const refs = evidence(a.evidence);
        const lookupResult = await this.voiceResults(channelId, refs);
        checkVoiceReferences({ replyTo: [], handedMessageIds: new Set(), evidence: refs, lookupResult });
        await this.peer.reply({
          channelId, from: agentId, correlationId: str(a.correlationId) ?? "", text: str(a.text) ?? "",
          outcome: a.outcome === "declined" ? "declined" : "answered", evidence: refs,
        });
        return { replied: true };
      }
      case "peer.tell":
        this.toldColleague.add(runId);
        return this.peer.tell({ channelId, from: agentId, to: target(a.to) as FlowPeerTarget, text: str(a.text) ?? "", hop, projectId: current?.projectId ?? await this.deps.repo.projectId(channelId), ...(str(a.threadId) ? { threadId: str(a.threadId)! } : {}) });
      default:
        throw new FlowAgentToolError(`未知工具 ${call.toolId}。`, "VALIDATION");
    }
  }

  private async toolBackground(
    call: FlowAgentToolCall,
    marker: Marker,
    toolId: keyof typeof flowBackgroundToolSchemas,
  ): Promise<Record<string, unknown>> {
    const { channelId, agentId } = marker;
    if (marker.role === "member" && agentId) {
      const current = await this.sessions.get(channelId, agentId);
      checkVoiceIdentity({ marker, current, sessionId: call.sessionId, runId: call.runId });
      const members = await this.deps.repo.ledger.listMembers(channelId);
      if (!members.some((member) => member.agentId === agentId))
        throw new FlowAgentToolError("只有在任成员可以查阅或提议共享背景。", "FORBIDDEN");
    } else if (marker.role === "executor" && marker.threadId && toolId !== "flow.background.propose") {
      const thread = await this.deps.repo.getThread(channelId, marker.threadId);
      if (thread?.view.rootSessionId !== call.sessionId)
        throw new FlowAgentToolError("这条执行会话已被接续。", "FORBIDDEN");
    } else {
      throw new FlowAgentToolError("共享背景提议仅供 Flow 成员提交。", "FORBIDDEN");
    }
    const [session, [run]] = await Promise.all([
      this.deps.runtime.getSession(call.sessionId),
      this.deps.runtime.listRuns(call.sessionId),
    ]);
    if (!call.runId || run?.runId !== call.runId || !ACTIVE.has(run.status))
      throw new FlowAgentToolError("只有当前运行轮可以访问共享背景。", "FORBIDDEN");
    const projectId = session?.projectId;
    if (!projectId) throw new FlowLedgerError("当前会话工作区不可用。", "UNAVAILABLE");
    const background = await this.deps.background?.();
    if (!background) throw new FlowLedgerError("项目共享背景暂不可用。", "UNAVAILABLE");

    switch (toolId) {
      case "flow.background.list": {
        const args = flowBackgroundToolSchemas[toolId].safeParse(call.args);
        if (!args.success) throw new FlowAgentToolError(args.error.message, "VALIDATION");
        const { items, total } = await background.list(projectId, args.data);
        const nextOffset = (args.data.offset ?? 0) + items.length;
        return { items, total, nextOffset: nextOffset < total && items.length ? nextOffset : null, dataOnly: true };
      }
      case "flow.background.read": {
        const args = flowBackgroundToolSchemas[toolId].safeParse(call.args);
        if (!args.success) throw new FlowAgentToolError(args.error.message, "VALIDATION");
        const entry = await background.read(projectId, args.data.entryId);
        if (!entry) throw new FlowAgentToolError("当前工作区找不到这条已发布背景。", "NOT_FOUND");
        const { source, publishedBy: _publishedBy, ...data } = entry;
        return { ...data, source: { kind: source.kind }, dataOnly: true };
      }
      case "flow.background.propose": {
        const args = flowBackgroundToolSchemas[toolId].safeParse(call.args);
        if (!args.success) throw new FlowAgentToolError(args.error.message, "VALIDATION");
        if (!agentId) throw new FlowAgentToolError("无法确认提议成员。", "FORBIDDEN");
        const { seq, messageId } = args.data.source;
        const batch = await this.runBatch(channelId, agentId, call.sessionId, call.runId);
        const sourceItem = batch.find((item) => item.messageId === messageId || item.sourceMessageId === messageId);
        if (!sourceItem)
          throw new FlowAgentToolError("提议来源必须是本轮收到的频道消息。", "FORBIDDEN");
        const event = await readFlowMessageEvent(this.deps.repo.ledger, channelId, seq, messageId);
        const linkedItem = !sourceItem.projectId && sourceItem.threadId
          ? await this.deps.repo.getThread(channelId, sourceItem.threadId)
          : null;
        const scopedProjects = [sourceItem.projectId ?? linkedItem?.view.projectId, event.payload.projectId];
        if (scopedProjects.some((id) => id && id !== projectId))
          throw new FlowAgentToolError("提议来源与当前会话工作区不同。", "FORBIDDEN");
        const proposal = await background.propose(
          projectId, args.data.change, { kind: "member", agentId, channelId, seq, messageId }, args.data.requestId,
        );
        let notified = false;
        if (proposal.status === "pending") {
          try {
            const destination = await this.userVisibleChannel(channelId, agentId);
            const href = `/memory?backgroundProjectId=${encodeURIComponent(projectId)}&proposalId=${encodeURIComponent(proposal.id)}`;
            await this.systemNote(destination, `有一项共享背景提议待审。[查看提议](${href})`, `background:${projectId}:${proposal.id}`);
            notified = true;
          } catch (error) {
            this.deps.onError?.(`background reminder ${proposal.id}`, error);
          }
        }
        return { id: proposal.id, projectId: proposal.projectId, status: proposal.status, notified };
      }
    }
  }

  
  private async runBatch(channelId: string, agentId: string, sessionId: string, runId: string): Promise<FlowMemberInboxItem[]> {
    const runs = await this.deps.runtime.listRuns(sessionId).catch(() => []);
    const run = runs.find((r) => r.runId === runId);
    return this.inbox.batchOf(channelId, agentId, run?.requestId ? stripMemberTurnSuffix(run.requestId) : undefined);
  }

  private async coordinatedThread(channelId: string, agentId: string, threadId: string | undefined, batch: FlowMemberInboxItem[]): Promise<FlowThreadRecord> {
    if (!threadId) throw new FlowAgentToolError("threadId 必填。", "VALIDATION");
    const home = await this.works.delegatedChannel(channelId, threadId) ?? channelId;
    const record = await this.deps.repo.getThread(home, threadId);
    const requester = record?.memberAgent?.requestedBy;
    if (!record || !(record.view.ownerAgentId === agentId || requester?.channelId === channelId && requester.agentId === agentId))
      throw new FlowAgentToolError("只有负责人或发起委派的成员能调度这件事。", "FORBIDDEN");
    const recovery = batch.find(entry => entry.recoverWork && entry.threadId === threadId);
    if (recovery) {
      const [latest] = await this.deps.runtime.listRuns(record.view.rootSessionId);
      const session = await this.deps.runtime.getSession(record.view.rootSessionId);
      if (latest?.runId !== recovery.settledRunId || !["completed", "failed"].includes(session?.status ?? "") || record.view.userIntervened || record.view.closedAt)
        throw new FlowAgentToolError("旧轮次已由他人接续或停止，请重新查看当前进展。", "FORBIDDEN");
    } else if (batch.some(entry => entry.threadId === threadId && entry.kind === "thread_blocked" && entry.replyOnly)) {
      throw new FlowAgentToolError("事项已由用户暂停、停止或正在等待审批。", "FORBIDDEN");
    }
    return record;
  }

  private async ownedThread(channelId: string, agentId: string, threadId: string | undefined): Promise<FlowThreadRecord> {
    const record = threadId ? await this.deps.repo.getThread(channelId, threadId) : null;
    if (!record) throw new FlowAgentToolError(`事项 ${threadId ?? "(空)"} 不在本群。`, "NOT_FOUND");
    if (record.view.ownerAgentId !== agentId) throw new FlowAgentToolError("你不是这件事的负责人；可以 peer.ask 负责人。", "FORBIDDEN");
    return record;
  }

  private async voiceResults(channelId: string, refs: readonly FlowEvidenceRef[]) {
    const requests = new Map(refs.flatMap((ref) => ref.runId ? [[`${ref.threadId}/${ref.runId}`, ref] as const] : []));
    const results = new Map(await Promise.all([...requests].map(async ([key, ref]) => {
      const local = await this.results.get(channelId, ref.threadId, ref.runId!);
      const source = local ? null : await this.works.delegatedChannel(channelId, ref.threadId);
      const result = source ? await this.results.get(source, ref.threadId, ref.runId!) : local;
      const thread = result ? await this.deps.repo.getThread(source ?? channelId, ref.threadId) : null;
      return [key, result && thread ? withCurrentAcceptance(thread, result) : result] as const;
    })));
    return (threadId: string, runId: string) => results.get(`${threadId}/${runId}`) ?? undefined;
  }

  private async latestVerifiedResults(channelId: string, threadIds: readonly string[]) {
    const verified = await Promise.all(threadIds.map(async (threadId) => {
      const source = await this.works.delegatedChannel(channelId, threadId) ?? channelId;
      const thread = await this.deps.repo.getThread(source, threadId);
      if (!thread) return null;
      const sessionId = thread.view.rootSessionId;
      const [[run], mailbox] = await Promise.all([
        this.deps.runtime.listRuns(sessionId).catch(() => []),
        this.deps.repo.getMailbox(source, threadId),
      ]);
      if (mailbox.inflight || mailbox.blocked || pendingEntries(mailbox).length) return null;
      if (run?.status !== "completed") return null;
      const result = await this.results.get(source, threadId, run.runId);
      return result?.sessionId === sessionId && !pendingAcceptance(thread, result).length && flowResultSupportsCompletion(result) ? [threadId, run.runId] as const : null;
    }));
    return new Map(verified.filter((entry) => entry !== null));
  }

  
  private async unhandledRecoveries(channelId: string, batch: FlowMemberInboxItem[]) {
    const open: Array<{ home: string; threadId: string; runId: string; inspectedBy?: string }> = [];
    for (const entry of batch) {
      if (!entry.recoverWork || !entry.threadId || !entry.settledRunId) continue;
      const { threadId, settledRunId: runId } = entry;
      const home = await this.works.delegatedChannel(channelId, threadId) ?? channelId;
      const record = await this.deps.repo.getThread(home, threadId);
      if (!record || record.view.closedAt || record.view.userIntervened || record.view.handoffs?.some(h => h.state === "offered")) continue;
      const [session, runs, box, documented] = await Promise.all([
        this.deps.runtime.getSession(record.view.rootSessionId), this.deps.runtime.listRuns(record.view.rootSessionId),
        this.deps.repo.getMailbox(home, threadId), this.deps.repo.read<RecoveryReview>(home, recoveryBlockerKey(threadId, runId)),
      ]);
      if (runs[0]?.runId === runId && ["completed", "failed"].includes(session?.status ?? "") &&
          !box.inflight && !box.entries.some(e => e.index > box.deliveredThrough) && !documented?.blocker)
        open.push({ home, threadId, runId, inspectedBy: documented?.inspectedBy });
    }
    return open;
  }

  private async toolPost(channelId: string, agentId: string, sessionId: string, runId: string, a: Record<string, unknown>, batch: FlowMemberInboxItem[]): Promise<Record<string, unknown>> {
    const text = str(a.text) ?? "";
    if (!text) throw new FlowVoiceError("text 不能为空。", "VALIDATION");
    if (text.length > FLOW_POST_TEXT_INPUT_MAX_CHARS)
      throw new FlowVoiceError(`text 最多 ${FLOW_POST_TEXT_INPUT_MAX_CHARS} 字。`, "VALIDATION");
    const visualization = checkPostVisualization(a.visualization);
    const reportKey = settlementReportKey(agentId, batch);
    const detail = checkPostDetail(a.detail);
    const aboutThreadId = str(a.threadId);
    const replyTo = strs(a.replyTo);
    if (reportKey) {
      for (const entry of batch) {
        if (entry.kind === "user_message" && !replyTo.includes(entry.messageId)) replyTo.push(entry.messageId);
      }
    }
    const supplied = evidence(a.evidence);
    const settled = settlementReferences(batch);
    const board = await this.boards.get(channelId, agentId);
    const commit = a.commit as Record<string, unknown> | undefined;
    const doneCommitment = board.commitments.find((item) => item.id === str(commit?.done) && item.state === "open");
    const threads = await this.deps.repo.listThreads(channelId);
    const ids = new Set(threads.map((t) => t.view.id));
    if (aboutThreadId && !ids.has(aboutThreadId) && !await this.works.delegatedChannel(channelId, aboutThreadId)) throw new FlowVoiceError(`事项 ${aboutThreadId} 不在本群。`, "REFERENCE");
    const lookupResult = await this.voiceResults(channelId, [...supplied, ...settled]);
    const refs = mergeEvidence(supplied, settled.filter((ref) => lookupResult(ref.threadId, ref.runId!)));
    checkVoiceReferences({
      replyTo, handedMessageIds: new Set(board.handed.map((m) => m.messageId)), evidence: refs,
      lookupResult,
    });
    if (doneCommitment?.threadIds.length) {
      const verified = await this.latestVerifiedResults(channelId, doneCommitment.threadIds);
      const backed = doneCommitment.threadIds.every((id) => refs.some((ref) => (
        ref.threadId === id && ref.runId === verified.get(id) && ref.kind !== "change" &&
        (ref.kind !== "check" || lookupResult(id, ref.runId!)?.checks.some((check) => check.id === ref.ref && check.status === "passed"))
      )));
      if (!backed) throw new FlowVoiceError("兑现承诺需要引用所有关联事项当前已通过检查的结果。", "REFERENCE");
    }
    if (a.completed === true || hasCompletionClaim(text) || (detail && hasCompletionClaim(detail.body))) {
      const workIds = new Set(batch.flatMap((entry) => entry.workId ? [entry.workId] : []));
      const workThreads = threads.filter((record) => record.workId && workIds.has(record.workId));
      const inScope = settled.length ? new Set(settled.map((ref) => ref.threadId)) : new Set(workThreads.map((record) => record.view.id));
      const cited = supplied.length ? supplied : settled;
      if (inScope.size && cited.some((ref) => !inScope.has(ref.threadId)))
        throw new FlowVoiceError("完成证据必须属于本轮正在回复的事项。", "REFERENCE");
      if (settled.length && cited.some((ref) => !settled.some((entry) => entry.threadId === ref.threadId && entry.runId === ref.runId)))
        throw new FlowVoiceError("完成证据需要引用本轮事项结果的 runId。", "REFERENCE");
      const completionRefs = mergeEvidence(cited, settled).filter((ref) => !aboutThreadId || ref.threadId === aboutThreadId);
      checkCompletionEvidence(completionRefs, lookupResult);
      const current = await this.latestVerifiedResults(channelId, [...new Set(completionRefs.map(ref => ref.threadId))]);
      if (completionRefs.some(ref => !current.has(ref.threadId) || current.get(ref.threadId) !== ref.runId))
        throw new FlowVoiceError("只能引用事项当前验收通过的执行轮宣布完成。", "REFERENCE");
    }
    const pending = await this.unhandledRecoveries(channelId, batch);
    const blockers = Array.isArray(a.recoveryBlockers) ? a.recoveryBlockers : [];
    const records = pending.map(item => {
      const entry = blockers.find(blocker => blocker?.threadId === item.threadId);
      const attempted = str(entry?.attempted);
      const blocker = str(entry?.blocker);
      if (item.inspectedBy !== agentId || !attempted || !blocker || attempted.length > 800 || blocker.length > 800)
        throw new FlowAgentToolError(`事项 ${item.threadId} 仍待验。先 thread.inspect 核对证据，再换工具或交接；确无其他可行路径时，在 recoveryBlockers 记录实际尝试 attempted 和剩余阻塞 blocker。`, "VALIDATION");
      return { ...item, attempted, blocker };
    });
    const messageId = reportKey ?? `m_member_${createHash("sha256").update(`${runId}|${text}`).digest("hex").slice(0, 16)}`;
    const sessionChannel = await this.channel(channelId);
    const visibleChannelId = await this.userVisibleChannel(channelId, agentId);
    if (visibleChannelId === channelId) {
      const channel = sessionChannel;
      if (channel.kind !== "direct") throw new FlowVoiceError("目录里找不到要发言的成员。", "REFERENCE");
    }
    
    if (!batch.some((e) => e.kind === "relay")) this.voice.take(channelId, agentId, flowChannelSettings(sessionChannel).budget);
    const relay = await this.relay.claim({ channelId, agentId, messageId, batch, relay: relayInput(a.relay) });
    const ask = questions(a.ask);
    const draft = {
      type: "message.posted" as const,
      actor: { kind: "agent" as const, agentId },
      payload: {
        messageId, text,
        ...(replyTo.length ? { replyTo } : {}),
        ...(refs.length ? { evidence: refs } : {}),
        ...(ask.length ? { ask } : {}),
        ...(detail ? { detail } : {}),
        ...(visualization ? { visualization } : {}),
        ...(relay ? { relay, correlationId: relay.chainId } : {}),
        authoredBy: { memberSessionId: sessionId, runId },
      },
      idempotencyKey: reportKey ?? `member-post:${messageId}`,
    };
    if (reportKey) {
      if (!(await this.appendSettlementReport(visibleChannelId, draft))) return { messageId, posted: false };
    } else await this.deps.repo.append(visibleChannelId, [draft]);
    for (const item of records) {
      await this.deps.repo.mutate<RecoveryReview>(item.home, recoveryBlockerKey(item.threadId, item.runId), current =>
        current?.blocker ? undefined : { inspectedBy: agentId, attempted: item.attempted, blocker: item.blocker, at: this.now() });
    }
    if (ask.length) {
      const refs = new Set(batch.filter((entry) => !replyTo.length || replyTo.includes(entry.messageId)).flatMap((entry) => entry.workId ?? []));
      await this.postAskCard(visibleChannelId, agentId, messageId, ask, {
        projectId: batch[0]?.projectId, homeId: channelId,
        ...(refs.size === 1 ? { workId: [...refs][0] } : {}),
      });
    }
    if (relay) await this.relay.pass(channelId, agentId, relay, text);
    const about = aboutThreadId ? threads.find((t) => t.view.id === aboutThreadId)!.view : null;
    const wake = await this.passMentions(channelId, agentId, messageId, text, batch, { skip: relay?.next, thread: about, hasEvidence: refs.length > 0 });
    const at = this.now();
    if (replyTo.length) await this.boards.markAnswered(channelId, agentId, replyTo, at);
    const note = typeof a.note === "string" ? a.note.slice(0, FLOW_NOTE_MAX_CHARS) : undefined;
    if (commit || note !== undefined)
      await this.boards.update(channelId, agentId, (b) => {
        let commitments = b.commitments;
        if (commit && str(commit.text)) commitments = [...commitments, { id: commitmentId(str(commit.text)!, at), text: clip(str(commit.text)!, 300), ...(replyTo[0] ? { messageId: replyTo[0] } : {}), threadIds: strs(commit.threadIds), state: "open", at }];
        else if (doneCommitment) commitments = commitments.map((c) => (c.id === doneCommitment.id && c.state === "open" ? { ...c, state: "done" as const } : c));
        else if (commit && str(commit.drop)) commitments = commitments.map((c) => (c.id === str(commit.drop) ? { ...c, state: "dropped" as const, reason: str(commit.reason) ?? "" } : c));
        return { ...b, commitments: commitments.slice(-50), ...(note !== undefined ? { note } : {}) };
      });
    return { messageId, posted: true, ...(visualization ? { visualizationPosted: true } : {}), ...wake, ...(relay ? { relay: { round: relay.round, rounds: relay.rounds, ...(relay.next ? { next: relay.next } : { ended: true }) } } : {}) };
  }

  




  private async postAskCard(
    channelId: string,
    agentId: string,
    messageId: string,
    ask: FlowChoiceQuestion[],
    dest?: { threadId?: string; fromAgentId?: string; projectId?: string; homeId?: string; workId?: string },
  ): Promise<void> {
    const cardId = `ask:${messageId}`;
    const first = ask[0]!;
    await this.deps.repo.mutate<{ agentId: string; messageId: string }>(channelId, `member-ask:${cardId}`, (current) =>
      current ? undefined : { agentId, messageId, projectId: dest?.projectId, homeId: dest?.homeId, workId: dest?.workId });
    await this.deps.repo.upsertCard(channelId, {
      cardId,
      kind: "choice",
      state: "open",
      ...(dest?.threadId ? { threadId: dest.threadId } : {}),
      data: {
        question: first.label,
        options: (first.options ?? []).map((option) => option.label),
        questions: ask,
        ...(dest?.fromAgentId ? { fromAgentId: dest.fromAgentId } : {}),
      },
    } as Omit<FlowCard, "revision">);
  }

  



  async answerAsk(
    channelId: string,
    card: FlowCard,
    request: { action: string; option?: number; answers?: Record<string, unknown> },
  ): Promise<boolean> {
    if (card.kind !== "choice") return false;
    const poster = await this.deps.repo.read<{ agentId: string; messageId: string; projectId?: string; homeId?: string; workId?: string }>(channelId, `member-ask:${card.cardId}`);
    if (!poster) return false;
    const questions = card.data.questions ?? [];
    let said: string;
    if (request.action === "skip") said = "用户跳过了这个问题。";
    else if (request.action === "pick") {
      const picked = questions[0]?.options?.[request.option ?? 0];
      if (!picked) throw new FlowAgentToolError("Pick an existing option.", "VALIDATION");
      said = `${questions[0]!.label} → ${picked.label}`;
    } else {
      const answers = request.answers ?? {};
      said = Object.entries(answers).map(([id, value]) => {
        const label = questions.find((q) => q.id === id)?.label ?? id;
        return `${label} → ${Array.isArray(value) ? value.join("、") : String(value)}`;
      }).join("\n");
    }
    const homeId = poster.homeId ?? await this.memberHomeChannel(poster.agentId, channelId);
    await this.inbox.enqueue(homeId, poster.agentId, [{
      kind: "notice", projectId: poster.projectId, workId: poster.workId, messageId: `ask_answer_${card.cardId}`, sourceMessageId: poster.messageId, at: this.now(),
      text: `用户回答了你的提问：\n${said}`,
    }]);
    this.wake(homeId, poster.agentId);
    return true;
  }

  







  private async passMentions(
    channelId: string, from: string, messageId: string, text: string, batch: FlowMemberInboxItem[],
    opts: { skip?: string; thread: FlowThread | null; hasEvidence: boolean },
  ): Promise<{ woke?: string[]; notWoken?: Array<{ name: string; reason: string }> }> {
    const members = await this.deps.repo.ledger.listMembers(channelId);
    const targets = mentionedMembers(text, members).filter((m) => m.agentId !== from && m.agentId !== opts.skip);
    if (!targets.length) return {};
    const driver = wakeDriver({ batch, thread: opts.thread });
    const notWoken: Array<{ name: string; reason: string }> = [];
    const due = targets.filter((m) => {
      if (!driver) {
        notWoken.push({ name: m.name, reason: opts.thread ? "事项已结束" : "没有驱动事项：要同事动手请写 threadId，或用 peer.ask 提问" });
        return false;
      }
      if (isEmptyWakeBack({ batch, to: m.agentId, hasEvidence: opts.hasEvidence })) {
        notWoken.push({ name: m.name, reason: "回给叫醒你的同事且没有新证据，不再叫醒" });
        return false;
      }
      return true;
    });
    if (!due.length) return { notWoken };
    const name = members.find((m) => m.agentId === from)?.name ?? from;
    const hop = nextAgentHop(hopOfEntries(batch));
    if (hopOverCap(hop, flowChannelSettings(await this.channel(channelId)).hop)) {
      await this.escalate(channelId, `成员之间已经转了 ${hop - 1} 跳：${name} @ ${due.map((m) => m.name).join("、")}：${clip(text, 200)}`, `mention:${messageId}`, {
        fromAgentId: from,
        ...(opts.thread ? { threadId: opts.thread.id } : {}),
      });
      return { notWoken: [...notWoken, ...due.map((m) => ({ name: m.name, reason: "互聊跳数已用完，已转给用户" }))] };
    }
    const correlationId = correlationOfEntries(batch) ?? messageId;
    for (const target of due) {
      await this.inbox.enqueue(channelId, target.agentId, [{
        kind: "mention", projectId: opts.thread?.projectId ?? batch[0]?.projectId, messageId: `mention_${messageId}`, sourceMessageId: messageId, fromAgentId: from,
        text: `${name} 在群里 @ 了你：${text}`, at: this.now(), hop, correlationId,
        ...(opts.thread ? { threadId: opts.thread.id } : {}),
      }]);
      this.wake(channelId, target.agentId);
    }
    return { woke: due.map((m) => m.name), ...(notWoken.length ? { notWoken } : {}) };
  }

  private async toolSend(sourceChannelId: string, agentId: string, a: Record<string, unknown>, batch: FlowMemberInboxItem[]): Promise<Record<string, unknown>> {
    let record = await this.coordinatedThread(sourceChannelId, agentId, str(a.threadId), batch);
    const channelId = record.view.channelId;
    if (record.view.ownerAgentId === agentId && batch.some(e => e.needsHandoff && e.threadId === record.view.id))
      throw new FlowAgentToolError("这件事项需要交接。用 thread.handoff 选负责同事，修正目标会在接手后送达。", "VALIDATION");
    let text = str(a.text);
    if (!text) throw new FlowAgentToolError("text 不能为空。", "VALIDATION");
    if (batch.some((entry) => entry.projectId && entry.projectId !== record.view.projectId))
      throw new FlowAgentToolError("这个事项属于另一个工作区，请在当前工作区开事项。", "VALIDATION");
    const threadId = record.view.id;
    const relevant = batch.filter((entry) => entry.kind === "user_message" && entry.threadId === threadId && !entry.replyOnly && !entry.respondOnly);
    if (batch.length && !relevant.length && !batch.some(entry => entry.recoverWork && entry.threadId === threadId) && !batch.some(canStartFrom) && !batch.some((entry) => entry.kind === "handoff_offer" && entry.threadId === threadId))
      throw new FlowAgentToolError("本轮收件箱没有可补充到这个事项的条目。", "FORBIDDEN");
    const evidence = relevant.length ? await this.executorSourceMail(
      sourceChannelId,
      [...new Set(relevant.map((entry) => entry.sourceMessageId ?? entry.messageId))],
      relevant,
      record.view.projectId, await this.deps.repo.projectId(sourceChannelId),
    ) : [];
    if (a.acceptanceCriteria !== undefined && (!Array.isArray(a.acceptanceCriteria) || a.acceptanceCriteria.length > 20 ||
        a.acceptanceCriteria.some(label => typeof label !== "string" || !label.trim() || label.length > 500)))
      throw new FlowAgentToolError("acceptanceCriteria 最多 20 项，每项需要 1 到 500 个字符。", "VALIDATION");
    record = await this.deps.repo.restoreAcceptance(channelId, record);
    if (record.acceptance?.length && asksToAbandonAcceptance(text)) {
      const pending = pendingAcceptance(record, await this.results.latest(channelId, threadId));
      if (pending.length)
        throw new FlowAgentToolError("仍有待验项。请换工具或交接继续验证；确实受阻时报告待验。只有用户可在事项中明确跳过。", "VALIDATION");
    }
    const recovery = batch.find(entry => entry.recoverWork && entry.threadId === threadId);
    let messageId: string;
    if (recovery?.settledRunId) {
      const result = await this.results.get(channelId, threadId, recovery.settledRunId);
      const unfinished = [...new Set([...(result?.missingChecks ?? []), ...(result?.unpassedChecks ?? []), ...pendingAcceptance(record, result)])].sort();
      const tactic = JSON.stringify([record.view.rootSessionId, record.view.ownerAgentId, unfinished, a.fresh === true, text.trim().replace(/\s+/gu, " ")]);
      messageId = `recovery_${createHash("sha256").update(tactic).digest("hex").slice(0, 24)}`;
      const box = await this.deps.repo.getMailbox(channelId, threadId);
      if (box.entries.some(entry => entry.messageId === messageId))
        throw new FlowAgentToolError("该方案对同一组待验项已经派发。请换实际可用的工具、换负责人，或记录具体阻塞。", "VALIDATION");
    } else {
      messageId = `send_${createHash("sha256").update(`${threadId}|${text}|${this.now()}`).digest("hex").slice(0, 12)}`;
    }
    const labels = strs(a.acceptanceCriteria);
    const additions = namedCriteria(labels.length ? labels : writtenCriteria(text));
    let acceptance = record.acceptance ?? [];
    if (additions.length) {
      const updated = await this.deps.repo.updateThread(channelId, threadId, current => {
        const merged = mergeAcceptance(current.acceptance, additions);
        if (merged.filter(item => !item.waivedByMessageId).length > 50)
          throw new FlowAgentToolError("本事项一次最多验收 50 项；请拆分独立事项。", "VALIDATION");
        return merged === current.acceptance ? undefined : { ...current, acceptance: merged };
      });
      acceptance = updated?.acceptance ?? acceptance;
    }
    if (acceptance.length) text += "\n" + acceptanceInstructions(acceptance);
    if (a.fresh === true) {
      await this.deps.mailbox.enqueue(channelId, threadId, [{ origin: "agent", messageId, text, at: this.now() }, ...evidence]);
      const fresh = await this.handoff.continueSession(channelId, threadId, "fresh");
      return { threadId, fresh };
    }
    if (a.interrupt === true) {
      const runs = await this.deps.runtime.listRuns(record.view.rootSessionId);
      const session = await this.deps.runtime.getSession(record.view.rootSessionId);
      const userRun = runs[0] && runs[0].requestId && !runs[0].requestId.startsWith("flow") && ACTIVE.has(session?.status ?? "");
      if (userRun) throw new FlowAgentToolError("用户正在 Work 里直接操作这条会话，不能打断。", "FORBIDDEN");
      await this.deps.runtime.stop(record.view.rootSessionId, "interrupted", FLOW_USER_STOP_REASON).catch(() => undefined);
    }
    if (record.view.closedAt) await this.deps.repo.updateThread(channelId, threadId, (r) => { const { closedAt: _c, ...view } = r.view; return { ...r, view: { ...view, revision: r.view.revision + 1, updatedAt: this.now() } }; });
    await this.deps.mailbox.enqueue(channelId, threadId, [{ origin: "agent", messageId, text, at: this.now(), ...(a.interrupt === true ? { wake: true } : {}) }, ...evidence]);
    await this.deps.reconciler.reconcileThread(channelId, threadId);
    return { threadId, queued: true };
  }

}



function target(value: unknown): { agentId: string } | { capability: string } | { backTo: "previous" } {
  const v = (value ?? {}) as Record<string, unknown>;
  if (v.backTo === "previous") return { backTo: "previous" };
  if (str(v.capability)) return { capability: str(v.capability)! };
  if (str(v.agentId)) return { agentId: str(v.agentId)! };
  if (typeof value === "string" && value.trim()) return { agentId: value.trim() };
  throw new FlowAgentToolError("to 要写 { agentId } 或 { capability }。", "VALIDATION");
}

function relayInput(value: unknown): FlowRelayInput | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const to = v.to && typeof v.to === "object" ? (v.to as FlowPeerTarget) : undefined;
  return {
    ...(to ? { to } : {}),
    ...(typeof v.rounds === "number" ? { rounds: v.rounds } : {}),
    ...(v.stop === true ? { stop: true } : {}),
  };
}

function evidence(value: unknown): FlowEvidenceRef[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10) throw new FlowVoiceError("evidence 最多引用十条。", "VALIDATION");
  return value.map((raw): FlowEvidenceRef => {
    const v = (raw ?? {}) as Record<string, unknown>;
    const threadId = str(v.threadId);
    const runId = str(v.runId);
    const ref = str(v.ref);
    if (!threadId || !runId || (v.kind !== "result" && v.kind !== "check" && v.kind !== "change"))
      throw new FlowVoiceError("evidence 需要 threadId、runId 和证据类型。", "REFERENCE");
    if (v.kind !== "result" && !ref) throw new FlowVoiceError("检查和改动证据需要 ref。", "REFERENCE");
    return { threadId, runId, kind: v.kind, ...(ref ? { ref } : {}) };
  });
}

function mergeEvidence(...lists: readonly FlowEvidenceRef[][]): FlowEvidenceRef[] {
  const byIdentity = new Map<string, FlowEvidenceRef>();
  for (const list of lists) {
    for (const ref of list) byIdentity.set(JSON.stringify([ref.threadId, ref.runId, ref.kind, ref.ref]), ref);
  }
  return [...byIdentity.values()];
}

function settlementReferences(entries: readonly FlowMemberInboxItem[]): FlowEvidenceRef[] {
  return mergeEvidence(entries.flatMap((entry): FlowEvidenceRef[] => {
    if (entry.kind !== "thread_settled" || !entry.threadId) return [];
    const runId = settledRunId(entry);
    return runId ? [{ threadId: entry.threadId, runId, kind: "result" }] : [];
  }));
}

function settledRunId(entry: FlowMemberInboxItem): string | undefined {
  const prefix = `settled_${entry.threadId}_`;
  return entry.settledRunId ?? (entry.messageId.startsWith(prefix) ? entry.messageId.slice(prefix.length) : undefined);
}

function questions(value: unknown): FlowChoiceQuestion[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 5).flatMap((raw, i): FlowChoiceQuestion[] => {
    const v = (raw ?? {}) as Record<string, unknown>;
    const label = str(v.label) ?? str(v.question);
    if (!label) return [];
    const options = Array.isArray(v.options)
      ? (v.options as unknown[]).flatMap((o) => (typeof o === "string" ? [{ value: o, label: o }] : str((o as Record<string, unknown>)?.label) ? [{ value: str((o as Record<string, unknown>).value) ?? str((o as Record<string, unknown>).label)!, label: str((o as Record<string, unknown>).label)! }] : []))
      : [];
    return [{ id: str(v.id) ?? `q${i + 1}`, label: clip(label, 300), type: options.length ? "single_select" : "text", required: v.required !== false, ...(options.length ? { options: options.slice(0, 10) } : {}) }];
  });
}

function settlementReportKey(agentId: string, entries: readonly FlowMemberInboxItem[]): string | undefined {
  const ids = entries.filter((entry) => entry.kind === "thread_settled").map((entry) => entry.messageId);
  if (!ids.length) return undefined;
  const hash = createHash("sha256").update(JSON.stringify([agentId, ...ids])).digest("hex").slice(0, 24);
  return `m_settlement_${hash}`;
}

const OUTCOME_UPDATES: Record<FlowThreadResult["outcome"], string> = {
  done: "已完成",
  partial: "完成了一部分",
  failed: "执行遇到了问题",
  blocked: "暂时卡住了",
  need_input: "还需要你确认",
  unknown: "执行已结束，结果还没确认",
};

function settledUpdate(title: string, result: FlowThreadResult, nextStage: string, record: FlowThreadRecord | null): string {
  const candidate = (result.questions[0] ?? result.conclusion).replace(/```[\s\S]*?(?:```|$)/g, "").replace(/\s+/g, " ").trim();
  const detail = flowResultSupportsCompletion(result) || !hasCompletionClaim(candidate) ? candidate : "";
  const outcome = result.outcome === "done" && !flowResultSupportsCompletion(result) ? "partial" : result.outcome;
  const pending = [...new Set([...(result.missingChecks ?? []), ...(result.unpassedChecks ?? [])])];
  const status = pending.length ? `待验：${acceptanceLabels(record, pending).join("、")}${nextStage ? `，${nextStage}` : ""}` : nextStage || OUTCOME_UPDATES[outcome];
  const plainTitle = title.replace(/\x60/g, "").replace(/\s+/g, " ");
  return `「${clip(plainTitle, 40)}」${status}${detail ? `，${detail}` : ""}`;
}

function settledUpdateOf(updates: readonly string[]): string {
  if (!updates.length) return "这一阶段已经结束，详细情况可以在事项里查看。";
  const shown = updates.slice(0, 3);
  const more = updates.length > shown.length ? `另外 ${updates.length - shown.length} 项也有进展，详情可在事项里查看。` : "";
  const limit = Math.floor((FLOW_POST_MAX_CHARS - more.length) / shown.length) - 1;
  return shown.map((update) => `${clip(update.replace(/\x60/g, "").replace(/\s+/g, " ").replace(/[。！？.!?]+$/, ""), limit)}。`).join("") + more;
}


export function describeResult(result: FlowThreadResult, changedFiles: number): string {
  const passed = result.checks.filter((c) => c.status === "passed").length;
  const failed = result.checks.filter((c) => c.status === "failed").map((c) => c.id);
  const parts = [
    `结果 ${result.outcome}（run ${result.runId}）：${result.conclusion}`,
    result.checks.length
      ? `检查 ${passed}/${result.checks.length} 通过${failed.length ? `，失败：${failed.join("、")}` : ""}${result.missingChecks?.length ? `，缺少：${result.missingChecks.join("、")}` : ""}${result.unpassedChecks?.length ? `，必需检查未通过：${result.unpassedChecks.join("、")}` : ""}；改动 ${changedFiles || result.changes.length} 个文件`
      : `改动 ${changedFiles || result.changes.length} 个文件`,
    result.questions.length ? `待决问题：${result.questions.join("；")}` : "",
    result.risks.length ? `风险：${result.risks.join("；")}` : "",
  ].filter(Boolean);
  return clip(parts.join("\n"), 600);
}

export { consecutiveOutcomes, FLOW_MEMBER_SESSION_PREFIX };
export type { FlowMemberInboxItem, FlowCard };
