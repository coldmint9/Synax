














import { createHash } from "node:crypto";
import { flowMemberMode, flowMemberPermissionTier, type FlowCard, type FlowEventOf, type FlowMember, type FlowMessageAttachment, type FlowThread } from "../../../../packages/contracts/flow.js";
import {
  flowAssemblyForExecutor,
  resolveFlowUnitMode,
  resolveFlowUnitSessionPolicy,
  type FlowUnitModelOption,
  type FlowUnitSessionRole,
} from "./unit-session-policy.js";
import { flowAssemblyFromText, type FlowCapabilityAssembly } from "./capability-assembly.js";
import { FlowLedgerError, type FlowDecisionApplier, type FlowLedger, type FlowReadResult, type FlowRouteDecision } from "./flow-ports.js";
import { FLOW_USER_STOP_REASON, type FlowRuntimePort, type FlowSessionConfig, type FlowSessionMode } from "./delivery-adapter.js";
import { flowAttachmentEvidence, type FlowMailboxService } from "./mailbox-service.js";
import { flowRouteMode, flowRouteModeOf, mentionedMembers, type FlowRouteMode } from "./router-policy.js";
import type { FlowReconciler } from "./reconciler.js";
import { flowWorkId, FlowWorkLedger, workRouteKey } from "./work-ledger.js";
import { rememberKey, type FlowMailItem, type FlowThreadRecord, type FlowThreadRepository } from "./thread-repository.js";

export const FLOW_DEFAULT_PROFILE_ID = "synax";

export const FLOW_SESSION_ID_PREFIX = "ars_flow_";
const TITLE_MAX = 40;


export type FlowThreadMode = FlowSessionMode;












export function resolveFlowThreadMode(
  owner: FlowMember | null | undefined,
  routeMode?: unknown,
  assembly?: FlowCapabilityAssembly,
  sessionRole: FlowUnitSessionRole = "executor",
): FlowThreadMode {
  const prepared = sessionRole === "executor" && assembly ? flowAssemblyForExecutor(assembly) : assembly;
  return resolveFlowUnitMode({
    pinnedMode: owner ? flowMemberMode(owner) : "auto",
    routeMode,
    assembly: prepared,
    sessionRole,
  });
}

export function flowRouteKey(decision: Pick<FlowRouteDecision, "channelId" | "messageIds" | "action" | "threadId"> & Partial<Pick<FlowRouteDecision, "agentId">>): string {
  const ids = [...decision.messageIds].sort().join(",");
  return createHash("sha256").update(`${decision.channelId}|${ids}|${decision.action}|${decision.threadId ?? ""}|${decision.agentId ?? ""}`).digest("hex").slice(0, 24);
}


export function sessionConfigOf(
  member: FlowMember | null | undefined,
  mode: FlowThreadMode,
  policy?: { model?: string; reasoningEffort?: string },
): FlowSessionConfig | undefined {
  if (!member && !policy) return { mode };
  const config: FlowSessionConfig = {
    ...(member ? { permissionTier: flowMemberPermissionTier(member) } : {}),
    mode,
    ...(policy?.model ? { model: policy.model } : !policy && member?.model ? { model: member.model } : {}),
    ...(policy?.reasoningEffort ? { reasoningEffort: policy.reasoningEffort } : !policy && member?.reasoningEffort ? { reasoningEffort: member.reasoningEffort } : {}),
    ...(member?.skillIds?.length ? { skillIds: [...member.skillIds] } : {}),
    ...(member?.mcpServerIds?.length ? { mcpServerIds: [...member.mcpServerIds] } : {}),
  };
  return Object.keys(config).length > 0 ? config : undefined;
}

export function flowUnitPolicyForMember(
  member: FlowMember | null | undefined,
  input: {
    assembly?: FlowCapabilityAssembly;
    routeMode?: unknown;
    requestedMode?: unknown;
    requestedModel?: string;
    requestedEffort?: string;
    availableModels?: readonly FlowUnitModelOption[];
    sessionRole?: FlowUnitSessionRole;
  } = {},
) {
  return resolveFlowUnitSessionPolicy({
    pinnedMode: member ? flowMemberMode(member) : "auto",
    routeMode: input.routeMode,
    assembly: input.assembly,
    sessionRole: input.sessionRole ?? "executor",
    ownerModel: member?.model,
    ownerEffort: member?.reasoningEffort,
    requestedMode: input.requestedMode,
    requestedModel: input.requestedModel,
    requestedEffort: input.requestedEffort,
    availableModels: input.availableModels,
  });
}


export function pickedProjectId(
  messages: ReadonlyArray<{ payload: { projectId?: string } }>,
): string | undefined {
  return [...messages].reverse().find((m) => m.payload.projectId)?.payload.projectId;
}






export function resolveNewThreadProjectId(
  decision: Pick<FlowRouteDecision, "projectId">,
  messages: ReadonlyArray<{ payload: { projectId?: string } }>,
  channelProjectId: string,
): string {
  return pickedProjectId(messages) ?? decision.projectId ?? channelProjectId;
}

export function flowThreadTitle(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "新事项";
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}





export function pickOwner(
  members: FlowMember[],
  threads: Array<Pick<FlowThread, "ownerAgentId" | "status">>,
  decision: Pick<FlowRouteDecision, "agentId" | "role">,
): FlowMember | null {
  if (decision.agentId) {
    const exact = members.find((m) => m.agentId === decision.agentId);
    if (exact) return exact;
  }
  const load = (m: FlowMember) =>
    threads.filter((t) => t.ownerAgentId === m.agentId && t.status !== "completed" && t.status !== "stopped" && t.status !== "failed").length;
  const byLoad = (list: FlowMember[]) => [...list].sort((a, b) => load(a) - load(b) || a.joinedSeq - b.joinedSeq)[0] ?? null;
  const ofRole = decision.role ? members.filter((m) => m.role === decision.role) : [];
  return byLoad(ofRole) ?? byLoad(members);
}

export interface FlowDecisionApplierDeps {
  repo: FlowThreadRepository;
  runtime: FlowRuntimePort;
  mailbox: FlowMailboxService;
  reconciler: FlowReconciler;
  defaultProfileId?: string;
  now?: () => string;
}

type PostedMessage = FlowEventOf<"message.posted">;

export interface FlowMemberHandoffOptions {
  needsHandoff?: boolean;
  executionRequested?: boolean;
  workId?: string;
  focus?: string;
  mode?: FlowRouteMode;
  respondOnly?: boolean;
  takenBy?: string;
  replyOnly?: boolean;
  projectId?: string;
}


export interface FlowMemberAgentLike {
  coordinatesLocalItem(channelId: string, agentId: string, projectId: string,
    messages: Array<{ messageId: string; text: string; mentionAgentIds?: string[] }>): Promise<boolean>;
  handToMember(
    channelId: string,
    agentId: string,
    messages: Array<{ messageId: string; text: string; at: string; threadId?: string; attachments?: FlowMessageAttachment[]; mentionAgentIds?: string[] }>,
    opts?: FlowMemberHandoffOptions,
  ): Promise<void>;
  notifyControl(channelId: string, threadId: string, control: string): Promise<void>;
}

export class FlowDecisionApplierService implements FlowDecisionApplier {
  private readonly now: () => string;
  private readonly works: FlowWorkLedger;
  private members?: FlowMemberAgentLike;
  private membersOn: () => boolean = () => false;

  constructor(private readonly deps: FlowDecisionApplierDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
    this.works = new FlowWorkLedger(deps.repo, this.now);
  }

  
  attachMembers(members: FlowMemberAgentLike, on: () => boolean): void {
    this.members = members;
    this.membersOn = on;
  }

  async apply(decision: FlowRouteDecision): Promise<void> {
    const key = flowRouteKey(decision);
    const messages = await this.messages(decision.channelId, decision.messageIds);
    const delegated = decision.threadId && (decision.action === "continue" || decision.action === "control")
      ? await this.works.delegatedChannel(decision.channelId, decision.threadId) : null;
    if (decision.action === "continue" && decision.threadId) {
      const handled = new Set<string>();
      for (const message of messages) {
        
        if (message.actor.kind !== "user" || message.payload.replyToThreadId !== decision.threadId) continue;
        const requested = /^跳过验收[ \t]+([^\r\n]+)$/u.exec(message.payload.text.trim())?.[1]?.trim();
        if (!requested) continue;
        const id = message.payload.messageId;
        await this.applyUserWaiver(delegated ?? decision.channelId, decision.threadId, message, requested, {
          ...decision, messageIds: [id],
        });
        handled.add(id);
      }
      if (handled.size) {
        const remaining = decision.messageIds.filter((id) => !handled.has(id));
        if (remaining.length) await this.apply({ ...decision, messageIds: remaining });
        return;
      }
    }
    if (delegated && decision.action === "continue") return this.continueThread(decision, key, messages, delegated);
    if (delegated && decision.action === "control") {
      await this.control(decision, key, delegated);
      if (this.membersOn() && decision.threadId) await this.members?.notifyControl(delegated, decision.threadId, decision.control ?? "stop");
      return;
    }
    if (this.members && this.membersOn()) {
      const handled = await this.applyAsMembers(decision, key, messages);
      if (handled) return;
    }
    switch (decision.action) {
      case "new_thread":
        return this.newThread({ ...decision, action: "new_thread" }, key, messages, flowRouteModeOf(decision));
      case "answer":
        
        return this.newThread({ ...decision, action: "new_thread" }, key, messages);
      case "continue":
        return this.continueThread(decision, key, messages);
      case "control":
        return this.control(decision, key);
      case "clarify":
        return this.clarify(decision, key, messages);
      case "reply":
        return this.reply(decision, key);
    }
  }

  

  private async newThread(
    decision: FlowRouteDecision,
    key: string,
    messages: PostedMessage[],
    routeMode?: FlowRouteMode,
  ): Promise<void> {
    const { channelId } = decision;
    
    const workId = flowWorkId(channelId, decision.messageIds, decision.focus);
    const work = await this.works.get(channelId, workId);
    const legacyId = `t_${key.slice(0, 16)}`;
    let threadId = work?.threadId ?? `t_${workId.slice(0, 16)}`;
    let record = await this.deps.repo.getThread(channelId, threadId);
    if (!record && !work?.threadId) {
      const legacy = await this.deps.repo.getThread(channelId, legacyId);
      if (legacy) {
        threadId = legacy.view.id;
        record = legacy;
      }
    }
    if (record) {
      const assignment = await this.works.assign({
        channelId, workId, messageIds: decision.messageIds,
        ...(decision.focus ? { focus: decision.focus } : {}),
        ...(routeMode ? { mode: routeMode } : {}),
        ownerAgentId: work?.ownerAgentId ?? record.view.ownerAgentId,
      });
      if (!assignment.work.threadId) await this.works.bindThread(channelId, workId, record.view.id);
    } else {
      const [members, threads, channelProjectId] = await Promise.all([
        this.deps.repo.ledger.listMembers(channelId),
        this.deps.repo.listThreads(channelId),
        this.deps.repo.projectId(channelId),
      ]);
      const projectId = resolveNewThreadProjectId(decision, messages, channelProjectId);
      const picked = pickOwner(members, threads.map((t) => t.view), decision);
      
      const owner = work ? members.find((m) => m.agentId === work.ownerAgentId) ?? picked : picked;
      const assignment = await this.works.assign({
        channelId, workId, messageIds: decision.messageIds,
        ...(decision.focus ? { focus: decision.focus } : {}),
        ...(routeMode ? { mode: routeMode } : {}),
        ownerAgentId: owner?.agentId ?? decision.agentId ?? "",
      });
      const text = messages.map((m) => m.payload.text).join("\n");
      const at = this.now();
      const assembly = flowAssemblyForExecutor(flowAssemblyFromText(text));
      const policy = flowUnitPolicyForMember(owner, {
        assembly,
        routeMode: assignment.work.mode ?? routeMode,
      });
      const mode = policy.mode;
      const config = sessionConfigOf(owner, mode, policy);
      const view: FlowThread = {
        id: threadId,
        channelId,
        projectId,
        ownerAgentId: assignment.work.ownerAgentId,
        
        rootSessionId: `${FLOW_SESSION_ID_PREFIX}${workId}`,
        title: flowThreadTitle(text),
        brief: flowThreadTitle(text),
        mode,
        status: "running",
        revision: 1,
        createdAt: at,
        updatedAt: at,
      };
      record = await this.deps.repo.createThread(channelId, {
        view,
        publishedRevision: 0,
        projectId,
        profileId: owner?.profileId ?? this.deps.defaultProfileId ?? FLOW_DEFAULT_PROFILE_ID,
        prompt: text || view.title,
        
        ...(config ? { sessionConfig: config } : {}),
        sessionCreated: false,
        appliedKeys: [],
        workId,
        assembly,
      });
      await this.works.bindThread(channelId, workId, threadId);
      if (config)
        record = (await this.deps.repo.updateThread(channelId, threadId, (r) => ({ ...r, sessionConfig: config }))) ?? record;
    }
    await this.enqueue(channelId, threadId, record.view.projectId, messages, decision.focus);
    
    await this.deps.reconciler.reconcileThread(channelId, threadId);
    const settled = await this.deps.repo.getThread(channelId, threadId);
    if (settled && !settled.sessionCreated && !settled.sessionError)
      
      throw Object.assign(new Error(`Session for thread ${threadId} is not created yet.`), { code: "UNAVAILABLE" });
    const owner = (await this.deps.repo.ledger.listMembers(channelId)).find((m) => m.agentId === record!.view.ownerAgentId);
    await this.receipt(decision, workRouteKey(workId), {
      threadId,
      ...(record.view.ownerAgentId ? { agentId: record.view.ownerAgentId } : {}),
      label: `${owner?.name ?? "成员"} 接手`,
    });
  }

  private async continueThread(decision: FlowRouteDecision, key: string, messages: PostedMessage[], channelId = decision.channelId): Promise<void> {
    const record = await this.requireThread(channelId, decision.threadId);
    const threadId = record.view.id;
    await this.enqueue(channelId, threadId, record.view.projectId, messages, decision.focus, decision.stopFirst === true, {
      correction: decision.correction === true, memberExecutor: Boolean(record.memberAgent), sourceChannelId: decision.channelId,
    });
    if (decision.stopFirst) await this.once(channelId, threadId, `stop:${key}`, () => this.stopSession(record));
    await this.receipt(decision, key, { threadId, agentId: record.view.ownerAgentId, deliveryTarget: "executor", label: `补充到 ${record.view.title}` });
    await this.deps.reconciler.reconcileThread(channelId, threadId);
  }

  private async applyUserWaiver(
    channelId: string, threadId: string, message: PostedMessage, requested: string, decision: FlowRouteDecision,
  ): Promise<void> {
    const messageId = message.payload.messageId;
    const key = flowRouteKey(decision);
    await this.deps.repo.restoreAcceptance(channelId, await this.requireThread(channelId, threadId));
    const rejected = `waiver:rejected:${messageId}`;
    const record = await this.deps.repo.updateThread(channelId, threadId, (current) => {
      if (current.appliedKeys.includes(rejected)) return undefined;
      const criteria = current.acceptance ?? [];
      if (criteria.some((item) => item.waivedByMessageId === messageId)) return undefined;
      const matches = criteria.filter((item) => item.id === requested || item.label === requested);
      if (matches.length !== 1 || matches[0]!.waivedByMessageId)
        return { ...current, appliedKeys: rememberKey(current.appliedKeys, rejected) };
      const match = matches[0]!;
      return { ...current, acceptance: criteria.map((item) => item.id === match.id ? { ...item, waivedByMessageId: messageId } : item) };
    });
    if (!record) throw Object.assign(new Error(`Thread ${threadId} not found.`), { code: "NOT_FOUND" });
    const waived = record.acceptance?.find((item) => item.waivedByMessageId === messageId);
    if (!waived) {
      await this.deps.repo.append(decision.channelId, [{
        type: "message.posted", actor: { kind: "system" },
        payload: { messageId: `m_waiver_${key}`, text: "本次没有新增跳过的验收项。请核对事项中的待验项，并用「跳过验收 验收项ID」回复该事项。" },
        idempotencyKey: `waiver:${key}`,
      }]);
      await this.receipt(decision, key, { threadId, label: "未新增验收豁免" });
      return;
    }
    
    await this.continueThread({
      ...decision, stopFirst: false, correction: false,
      focus: `用户已明确跳过验收项 ${waived.id}（${waived.label}）。核对其余验收项，重新提交结构化结果。`,
    }, key, [message], channelId);
  }

  private async control(decision: FlowRouteDecision, key: string, channelId = decision.channelId): Promise<void> {
    const record = await this.requireThread(channelId, decision.threadId);
    const control = decision.control ?? "stop";
    await this.applyControl(channelId, record.view.id, control, `route:${key}`);
    const label = control === "pause" ? "已暂停" : control === "resume" ? "继续" : "已停止";
    await this.receipt(decision, key, { threadId: record.view.id, agentId: record.view.ownerAgentId, label: `${label} ${record.view.title}` });
  }

  
  async applyControl(channelId: string, threadId: string, control: "pause" | "resume" | "stop", onceKey: string): Promise<void> {
    const record = await this.requireThread(channelId, threadId);
    if (control === "resume") {
      await this.once(channelId, threadId, `control:${onceKey}`, async () => {
        const session = await this.deps.runtime.getSession(record.view.rootSessionId);
        const mailbox = await this.deps.repo.getMailbox(channelId, threadId);
        const hasMail = mailbox.entries.some((e) => e.index > mailbox.deliveredThrough);
        if (!hasMail && session && (session.status === "paused" || session.status === "interrupted" || session.status === "cancelled"))
          await this.deps.runtime.submit(record.view.rootSessionId, null, `flow-control:${threadId}:${onceKey}`, { origin: "user", mode: "continue" });
      });
      await this.deps.reconciler.reconcileThread(channelId, threadId, { force: true });
      return;
    }
    await this.once(channelId, threadId, `control:${onceKey}`, () => this.stopSession(record, control === "pause" ? "paused" : "interrupted"));
    await this.deps.reconciler.reconcileThread(channelId, threadId);
  }

  private async clarify(decision: FlowRouteDecision, key: string, messages: PostedMessage[]): Promise<void> {
    const { channelId } = decision;
    
    const projects = (decision.candidateProjects ?? []).slice(0, 6);
    if (projects.length > 1) {
      const mode = flowRouteMode(decision.pendingMode);
      const route = {
        ...(decision.agentId ? { agentId: decision.agentId } : {}),
        ...(decision.role ? { role: decision.role } : {}),
        ...(decision.focus ? { focus: decision.focus } : {}),
        ...(mode ? { mode } : {}),
      };
      const card = {
        cardId: `workspace:${key}`,
        kind: "choice",
        state: "open",
        data: {
          question: "在哪个工作区做？",
          options: projects.map((project) => project.name),
          candidateProjectIds: projects.map((project) => project.id),
          messageIds: messages.map((m) => m.payload.messageId),
          ...(Object.keys(route).length ? { route } : {}),
        },
      } as Omit<FlowCard, "revision">;
      await this.deps.repo.upsertCard(channelId, card);
      await this.receipt(decision, key, { label: "需要选择工作区" });
      return;
    }
    const candidates = (decision.candidateThreadIds ?? []).slice(0, 6);
    const titles = await Promise.all(
      candidates.map(async (id) => (await this.deps.repo.getThread(channelId, id))?.view.title ?? id),
    );
    const card = {
      cardId: `clarify:${key}`,
      kind: "choice",
      state: "open",
      data: {
        question: "这条消息补充到哪个事项？",
        options: titles,
        messageIds: messages.map((m) => m.payload.messageId),
        candidateThreadIds: candidates,
      },
    } as Omit<FlowCard, "revision">;
    await this.deps.repo.upsertCard(channelId, card);
    await this.receipt(decision, key, { label: "需要确认归属" });
  }

  private async reply(decision: FlowRouteDecision, key: string): Promise<void> {
    const { channelId } = decision;
    if (decision.replyKind === "status_digest") {
      const threads = (await this.deps.repo.listThreads(channelId))
        .map((r) => r.view)
        .filter((t) => t.status !== "completed")
        .map((t) => t.id);
      await this.deps.repo.upsertCard(channelId, {
        cardId: `digest:${key}`,
        kind: "digest",
        state: "open",
        data: { threadIds: threads },
      } as Omit<FlowCard, "revision">);
      await this.receipt(decision, key, { label: "已回答" });
      return;
    }
    
    if (!decision.replyText) {
      const asWork: FlowRouteDecision = { ...decision, action: "new_thread" };
      return this.newThread(asWork, flowRouteKey(asWork), await this.messages(channelId, decision.messageIds));
    }
    const [members, threads] = await Promise.all([
      this.deps.repo.ledger.listMembers(channelId),
      this.deps.repo.listThreads(channelId),
    ]);
    const speaker = pickOwner(members, threads.map((t) => t.view), decision);
    await this.deps.repo.append(channelId, [
      {
        type: "message.posted",
        actor: speaker ? { kind: "agent", agentId: speaker.agentId } : { kind: "system" },
        payload: { messageId: `m_reply_${key}`, text: decision.replyText },
        idempotencyKey: `reply:${key}`,
      },
    ]);
    await this.receipt(decision, key, { ...(speaker ? { agentId: speaker.agentId } : {}), label: `${speaker?.name ?? "群里"} 回复` });
  }

  

  




  private async applyAsMembers(decision: FlowRouteDecision, key: string, messages: PostedMessage[]): Promise<boolean> {
    const members = this.members!;
    const { channelId } = decision;
    if (decision.action === "clarify") return false;
    const list = await this.deps.repo.ledger.listMembers(channelId);
    let threadId: string | undefined;
    let agentId = decision.agentId;
    let record: FlowThreadRecord | null = null;
    const resuming = decision.action === "control" && decision.control === "resume";
    if ((decision.action === "continue" || resuming) && decision.threadId) {
      record = await this.deps.repo.getThread(channelId, decision.threadId);
      if (record) {
        threadId = record.view.id;
        agentId = record.view.ownerAgentId;
      }
    }
    const user = messages.filter(m => m.actor.kind === "user");
    const needsHandoff = !!record?.memberAgent && !record.view.userIntervened && !record.memberAgent.requestedBy && !record.memberAgent.selfAssignedByUser &&
      user.length > 0 && await members.coordinatesLocalItem(channelId, record.view.ownerAgentId, record.view.projectId, this.memberMessages(user));
    if (decision.action === "control" && !needsHandoff) {
      await this.control(decision, key);
      if (decision.threadId) await members.notifyControl(channelId, decision.threadId, decision.control ?? "stop");
      return true;
    }
    if (!needsHandoff && decision.action === "continue" && (decision.correction || decision.stopFirst)) return false;
    const owner = list.find((m) => m.agentId === agentId) ?? pickOwner(list, (await this.deps.repo.listThreads(channelId)).map((t) => t.view), decision);
    if (!owner) return false;
    const messageIds = user.map((m) => m.payload.messageId);
    const opening = !threadId && decision.action !== "reply";
    const workId = record?.workId ?? (opening && messageIds.length ? flowWorkId(channelId, messageIds, decision.focus) : undefined);
    
    const workspaceId = record?.view.projectId ?? pickedProjectId(messages) ?? decision.projectId;
    if (opening && workId && user.length) {
      const mode = flowRouteModeOf(decision);
      
      const assignment = await this.works.assign({
        channelId, workId, messageIds,
        ...(decision.focus ? { focus: decision.focus } : {}),
        ...(mode ? { mode } : {}),
        ownerAgentId: owner.agentId,
        ...(workspaceId ? { projectId: workspaceId } : {}),
      });
      const actualId = assignment.work.ownerAgentId;
      const actual = list.find((m) => m.agentId === actualId);
      const opts: FlowMemberHandoffOptions = {
        workId,
        
        executionRequested: decision.action === "new_thread" && decision.source === "model",
        focus: assignment.work.focus,
        mode: assignment.work.mode,
        projectId: assignment.work.projectId,
      };
      if (actualId !== owner.agentId) {
        if (this.isAddressed(owner.agentId, user, list))
          await members.handToMember(channelId, owner.agentId, this.memberMessages(user), {
            ...opts,
            respondOnly: true,
            ...(actual?.name ? { takenBy: actual.name } : {}),
          });
        await this.receipt({ ...decision, action: "answer" }, workRouteKey(workId), {
          agentId: actualId,
          deliveryTarget: "member", label: `${actual?.name ?? actualId} 接手`,
        });
        return true;
      }
      await members.handToMember(channelId, owner.agentId, this.memberMessages(user), opts);
      await this.receipt({ ...decision, action: "answer" }, workRouteKey(workId), {
        agentId: actualId,
        deliveryTarget: "member", label: `${actual?.name ?? owner.name} 接手`,
      });
      return true;
    }
    if (needsHandoff && record) {
      if (decision.stopFirst) await this.once(channelId, record.view.id, `stop:${key}`, () => this.stopSession(record!));
      await this.enqueue(channelId, record.view.id, record.view.projectId, user, decision.focus, resuming || decision.stopFirst === true, {
        correction: false, memberExecutor: true, sourceChannelId: channelId, handoffFrom: { agentId: record.view.ownerAgentId, sessionId: record.view.rootSessionId },
      });
    }
    if (user.length)
      await members.handToMember(channelId, owner.agentId, this.memberMessages(user, threadId), {
        ...(workId ? { workId } : {}),
        ...(needsHandoff ? { needsHandoff } : {}),
        ...(decision.focus ? { focus: decision.focus } : {}),
        
        
        ...(decision.action === "reply" ? { replyOnly: true } : {}),
        ...(workspaceId ? { projectId: workspaceId } : {}),
      });
    await this.receipt({ ...decision, action: "answer" }, key, {
      ...(threadId ? { threadId } : {}),
      agentId: owner.agentId,
      ...(user.length ? { deliveryTarget: "member" as const } : {}),
      label: threadId ? `${owner.name} 跟进` : `${owner.name} 接手`,
    });
    return true;
  }

  

  
  private memberMessages(messages: PostedMessage[], threadId?: string): Array<{
    messageId: string;
    text: string;
    at: string;
    threadId?: string;
    mentionAgentIds?: string[];
    attachments?: FlowMessageAttachment[];
  }> {
    return messages.map((m) => ({
      messageId: m.payload.messageId,
      text: m.payload.text,
      at: m.at,
      ...(m.payload.options?.mentionAgentIds?.length ? { mentionAgentIds: m.payload.options.mentionAgentIds } : {}),
      ...(threadId ? { threadId } : {}),
      ...(m.payload.attachments?.length ? { attachments: m.payload.attachments } : {}),
    }));
  }

  
  private isAddressed(agentId: string, messages: PostedMessage[], members: FlowMember[]): boolean {
    if (messages.some((m) => (m.payload.options?.mentionAgentIds ?? []).includes(agentId))) return true;
    return mentionedMembers(messages.map((m) => m.payload.text).join("\n"), members).some((m) => m.agentId === agentId);
  }

  private messages(channelId: string, ids: string[]): Promise<PostedMessage[]> {
    return findPostedMessages(this.deps.repo.ledger, channelId, ids);
  }

  private async enqueue(channelId: string, threadId: string, projectId: string, messages: PostedMessage[], focus?: string, wake = false, followup?: { correction: boolean; memberExecutor: boolean; sourceChannelId: string; handoffFrom?: FlowMailItem["handoffFrom"] }): Promise<void> {
    const channelProjectId = await this.deps.repo.projectId(followup?.sourceChannelId ?? channelId);
    const items: Array<Omit<FlowMailItem, "index">> = messages.map((m) => ({
      origin: m.actor.kind === "agent" || followup?.memberExecutor ? "agent" : "user",
      ...(followup?.memberExecutor && m.actor.kind === "user" ? { sourceUserMessageId: m.payload.messageId } : {}),
      ...(followup && followup.sourceChannelId !== channelId ? { receiptChannelId: followup.sourceChannelId } : {}),
      ...(followup?.handoffFrom ? { handoffFrom: followup.handoffFrom } : {}),
      ...(followup?.correction && m.actor.kind === "user" ? { correction: "live" as const } : {}),
      messageId: m.payload.messageId,
      text: m.payload.text,
      ...flowAttachmentEvidence(m.payload.attachments, projectId, channelProjectId),
      at: m.at,
      ...(focus ? { focus } : {}),
      
      ...(m.payload.hop !== undefined ? { hop: m.payload.hop } : {}),
      correlationId: m.payload.correlationId ?? m.payload.messageId,
      
      ...(wake && m.actor.kind !== "agent" ? { wake: true } : {}),
    }));
    await this.deps.mailbox.enqueue(channelId, threadId, items);
  }

  private async requireThread(channelId: string, threadId: string | undefined): Promise<FlowThreadRecord> {
    const record = threadId ? await this.deps.repo.getThread(channelId, threadId) : null;
    if (!record) throw Object.assign(new Error(`Thread ${threadId ?? "(none)"} not found.`), { code: "NOT_FOUND" });
    return record;
  }

  
  private async once(channelId: string, threadId: string, key: string, effect: () => Promise<void>): Promise<void> {
    const record = await this.deps.repo.getThread(channelId, threadId);
    if (record?.appliedKeys.includes(key)) return;
    await effect();
    await this.deps.repo.updateThread(channelId, threadId, (r) =>
      r.appliedKeys.includes(key) ? undefined : { ...r, appliedKeys: rememberKey(r.appliedKeys, key) },
    );
  }

  private async stopSession(record: FlowThreadRecord, mode: "paused" | "interrupted" = "paused"): Promise<void> {
    const session = await this.deps.runtime.getSession(record.view.rootSessionId);
    if (!session || !["queued", "running", "stopping", "waiting_permission", "waiting_input"].includes(session.status ?? "")) return;
    
    await this.deps.runtime.stop(record.view.rootSessionId, mode, FLOW_USER_STOP_REASON);
  }

  private async receipt(
    decision: FlowRouteDecision,
    key: string,
    extra: { threadId?: string; agentId?: string; label: string; deliveryTarget?: "member" | "executor" },
  ): Promise<void> {
    const draft = {
      type: "route.decided" as const,
      actor: { kind: "system" as const },
      payload: {
        messageIds: decision.messageIds,
        action: decision.action,
        ...(extra.threadId ? { threadId: extra.threadId } : {}),
        ...(extra.agentId ? { agentId: extra.agentId } : {}),
        ...(decision.focus ? { focus: decision.focus } : {}),
        label: extra.label,
      },
      idempotencyKey: `route:${key}`,
    };
    if (!extra.deliveryTarget) {
      await this.deps.repo.append(decision.channelId, [draft]);
      return;
    }
    try {
      await this.deps.repo.append(decision.channelId, [{ ...draft, payload: { ...draft.payload, deliveryTarget: extra.deliveryTarget } }]);
    } catch (error) {
      
      if (!(error instanceof FlowLedgerError) || error.code !== "IDEMPOTENCY_CONFLICT") throw error;
      await this.deps.repo.append(decision.channelId, [draft]);
    }
  }
}




export const FLOW_MESSAGE_LOOKUP_PAGE = 200;

export const FLOW_MESSAGE_LOOKUP_SCAN_LIMIT = 5_000;











export async function findPostedMessages(
  ledger: Pick<FlowLedger, "getChannel" | "read">,
  channelId: string,
  ids: readonly string[],
  options: { pageSize?: number; scanLimit?: number } = {},
): Promise<PostedMessage[]> {
  const wanted = new Set(ids);
  if (wanted.size === 0) return [];
  const found = new Map<string, PostedMessage>();
  const channel = await ledger.getChannel(channelId);
  const scanLimit = options.scanLimit ?? FLOW_MESSAGE_LOOKUP_SCAN_LIMIT;
  let limit = Math.max(1, options.pageSize ?? FLOW_MESSAGE_LOOKUP_PAGE);
  let before = channel.headSeq + 1;
  let scanned = 0;
  while (found.size < wanted.size && before > 1 && scanned < scanLimit) {
    let page: FlowReadResult;
    try {
      page = await ledger.read({ channelId, before, limit });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "PAYLOAD_TOO_LARGE" && limit > 1) {
        limit = Math.max(1, Math.ceil(limit / 2));
        continue;
      }
      throw error;
    }
    if (!page.events.length) break;
    scanned += page.events.length;
    for (const event of page.events)
      if (event.type === "message.posted" && wanted.has(event.payload.messageId)) found.set(event.payload.messageId, event);
    if (page.events[0]!.seq >= before) break;
    before = page.events[0]!.seq;
  }
  return ids.flatMap((id) => (found.has(id) ? [found.get(id)!] : []));
}
