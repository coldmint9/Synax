







import { memberSchedulesEvent } from "./member-board-repository.js";
import { memberCapabilitiesSchema } from "../../../../packages/contracts/flow-member-update.js";
import { createHash, randomUUID } from "node:crypto";
import {
  FLOW_MEMBER_LIMITS,
  FLOW_DEFAULT_PERMISSION_TIER,
  FLOW_MEMBER_MODES,
  FLOW_MEMBER_SHAPES,
  FLOW_MESSAGE_MAX_ATTACHMENTS,
  flowCardSummary,
  flowCardBelongsInThread,
  flowThreadStatusActive,
  flowThreadStatusNeedsYou,
  type FlowCard,
  type FlowChannel,
  type FlowChannelSummary,
  type FlowCreateChannelRequest,
  type FlowEvent,
  type FlowEventOf,
  type FlowEventsPage,
  type FlowLiveEvent,
  type FlowMemberSchedulesEvent,
  type FlowMember,
  type FlowMemberConfig,
  type FlowMessageOptions,
  type FlowPatchChannelRequest,
  type FlowPostMessageRequest,
  type FlowPostMessageResponse,
  type FlowSnapshot,
  type FlowThread,
  isCollaborationFlowChannelKind,
  isUserVisibleFlowChannelKind,
  isUserVisibleFlowEvent,
} from "../../../../packages/contracts/flow.js";
import { FlowLedgerError, type FlowLedger, type FlowReadResult, type FlowSignals } from "./flow-ports.js";
import { delegatedThreadKey } from "./work-ledger.js";
import { FlowPeerHistory } from "./peer-history.js";
import { FlowBotWorkIndex } from "./bot-work-index.js";
import { FLOW_CHANNEL_DIGEST_KEY, clearedDigest } from "./channel-digest-policy.js";
import { canonicalDirectoryMember, directoryHoldings } from "./member-directory-index.js";
import { stableJson } from "./memory-ledger.js";




export const FLOW_THREAD_META_PREFIX = "thread:";





export const flowCardMetaKey = (cardId: string): string => `card:${cardId}`;

export function flowCardFromMeta(value: unknown): FlowCard | null {
  if (!value || typeof value !== "object") return null;
  const wrapped = (value as { card?: unknown }).card;
  const card = (wrapped && typeof wrapped === "object" ? wrapped : value) as Partial<FlowCard>;
  return typeof card.cardId === "string" && typeof card.kind === "string" ? (card as FlowCard) : null;
}
export const flowThreadMetaKey = (threadId: string): string => `${FLOW_THREAD_META_PREFIX}${threadId}`;

export const FLOW_READ_META_KEY = "read";

export interface FlowReadPosition {
  seq: number;
}



export const FLOW_SNAPSHOT_EVENT_LIMIT = 50;
export const FLOW_RECENT_COMPLETED_THREADS = 10;

export const FLOW_UNREAD_CAP = 100;

export const FLOW_SUMMARY_SCAN = 200;
export const FLOW_PREVIEW_MAX_CHARS = 120;
export const FLOW_DEFAULT_MEMBER_CAP = 8;

export const FLOW_CHARTER_MAX_CHARS = 2_000;
const PERMISSION_TIERS: ReadonlySet<string> = new Set(["unrestricted", "auto"]);
const MEMBER_MODES: ReadonlySet<string> = new Set(FLOW_MEMBER_MODES);

export { FLOW_MEMBER_LIMITS };


export const FLOW_MESSAGE_LIMITS = {
  skillIds: 20,
  mcpServerIds: 32,
  model: 256,
  reasoningEffort: 32,
  mentionAgentIds: 50,
} as const;

export const FLOW_AGENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;


export function validateMemberConfig(config: FlowMemberConfig): void {
  if (!config.name?.trim()) throw validation("员工名字不能为空。");
  if (config.name.length > FLOW_MEMBER_LIMITS.name) throw validation("员工名字太长。");
  if ((config.role ?? "").length > FLOW_MEMBER_LIMITS.role) throw validation("员工简介太长。");
  if (!Number.isInteger(config.hue) || config.hue < 0 || config.hue > 359) throw validation("头像色必须是 0-359 的整数。");
  if (config.capabilities !== undefined && !memberCapabilitiesSchema.safeParse(config.capabilities).success) throw validation("成员能力列表无效。");
  if (config.shape !== undefined && !(FLOW_MEMBER_SHAPES as readonly string[]).includes(config.shape))
    throw validation("头像形状无效。");
  if ((config.profileId?.length ?? 0) > FLOW_MEMBER_LIMITS.profileId) throw validation("profileId 太长。");
  if ((config.model?.length ?? 0) > FLOW_MEMBER_LIMITS.model) throw validation("模型标识太长。");
  if ((config.reasoningEffort?.length ?? 0) > FLOW_MEMBER_LIMITS.reasoningEffort) throw validation("推理强度太长。");
  if ((config.instructions?.length ?? 0) > FLOW_MEMBER_LIMITS.instructions) throw validation("员工指令太长。");
  if ((config.skillIds?.length ?? 0) > FLOW_MEMBER_LIMITS.skillIds) throw validation("技能太多。");
  if ((config.mcpServerIds?.length ?? 0) > FLOW_MEMBER_LIMITS.mcpServerIds) throw validation("MCP 服务太多。");
  if (config.permissionTier !== undefined && !PERMISSION_TIERS.has(config.permissionTier))
    throw validation("权限只能是 unrestricted 或 auto。");
  if (config.mode !== undefined && !MEMBER_MODES.has(config.mode))
    throw validation("工作模式只能是 auto、goal 或 super。");
}

function validateCharter(charter: string | undefined): void {
  if ((charter?.length ?? 0) > FLOW_CHARTER_MAX_CHARS) throw validation(`群宗旨最多 ${FLOW_CHARTER_MAX_CHARS} 字。`);
}


export function validateMessageOptions(options: FlowMessageOptions, members: readonly FlowMember[]): void {
  if ((options.skillIds?.length ?? 0) > FLOW_MESSAGE_LIMITS.skillIds) throw validation("一条消息最多选 20 个技能。");
  if ((options.mcpServerIds?.length ?? 0) > FLOW_MESSAGE_LIMITS.mcpServerIds)
    throw validation("一条消息最多选 32 个 MCP 服务。");
  if ((options.model?.length ?? 0) > FLOW_MESSAGE_LIMITS.model) throw validation("模型标识太长。");
  if ((options.reasoningEffort?.length ?? 0) > FLOW_MESSAGE_LIMITS.reasoningEffort) throw validation("推理强度太长。");
  const mentions = options.mentionAgentIds ?? [];
  if (mentions.length > FLOW_MESSAGE_LIMITS.mentionAgentIds) throw validation("提及的成员太多。");
  const known = new Set(members.map((m) => m.agentId));
  for (const agentId of mentions) if (!known.has(agentId)) throw validation(`提及的成员不在群里：${agentId}`);
}

export interface FlowSummaryChange {
  projectId: string;
  channelId: string;
}

export interface FlowChannelServiceDeps {
  ledger: FlowLedger;
  signals: FlowSignals;
  
  liveValues?: (channelId: string) => FlowLiveEvent[];
  newChannelId?: () => string;
  



  forgetMemberMemory?: (channelId: string, agentId: string) => Promise<void>;
}

function validation(message: string, code: "VALIDATION" | "NOT_FOUND" = "VALIDATION"): FlowLedgerError {
  return new FlowLedgerError(message, code);
}


function compactMemberConfig(config: FlowMemberConfig): FlowMemberConfig {
  const out: FlowMemberConfig = { name: config.name.trim(), role: (config.role ?? "").trim(), hue: config.hue };
  const text = (value: string | undefined): string | undefined => (value && value.trim() ? value.trim() : undefined);
  if (config.capabilities) out.capabilities = config.capabilities;
  if (text(config.profileId)) out.profileId = text(config.profileId);
  if (text(config.model)) out.model = text(config.model);
  if (text(config.reasoningEffort)) out.reasoningEffort = text(config.reasoningEffort);
  if (config.instructions && config.instructions.trim()) out.instructions = config.instructions.trim();
  if (config.skillIds?.length) out.skillIds = [...new Set(config.skillIds.filter(Boolean))];
  if (config.mcpServerIds?.length) out.mcpServerIds = [...new Set(config.mcpServerIds.filter(Boolean))];
  if (config.shape && (FLOW_MEMBER_SHAPES as readonly string[]).includes(config.shape)) {
    out.shape = config.shape;
  }
  
  out.permissionTier = config.permissionTier ?? FLOW_DEFAULT_PERMISSION_TIER;
  if (config.mode) out.mode = config.mode;
  
  if (config.builtin) out.builtin = true;
  return out;
}


function flowMemberFingerprint(member: FlowMember): string {
  const { joinedSeq: _joinedSeq, ...rest } = member;
  return createHash("sha256").update(stableJson(rest)).digest("hex").slice(0, 32);
}

function compactMessageOptions(options: FlowMessageOptions | undefined): FlowMessageOptions | undefined {
  if (!options) return undefined;
  const out: FlowMessageOptions = {};
  const text = (value: string | undefined): string | undefined => (value && value.trim() ? value.trim() : undefined);
  if (options.mentionAgentIds?.length) out.mentionAgentIds = [...new Set(options.mentionAgentIds.filter(Boolean))];
  if (options.skillIds?.length) out.skillIds = [...new Set(options.skillIds.filter(Boolean))];
  if (options.mcpServerIds?.length) out.mcpServerIds = [...new Set(options.mcpServerIds.filter(Boolean))];
  if (text(options.model)) out.model = text(options.model);
  if (text(options.reasoningEffort)) out.reasoningEffort = text(options.reasoningEffort);
  return Object.keys(out).length > 0 ? out : undefined;
}

function readPositionSeq(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const seq = (value as Partial<FlowReadPosition> | null)?.seq;
  return typeof seq === "number" && Number.isFinite(seq) ? seq : 0;
}

function isThread(value: unknown): value is FlowThread {
  const v = value as Partial<FlowThread> | null;
  return !!v && typeof v.id === "string" && typeof v.status === "string";
}

function threadViews(records: readonly { value: unknown }[]): FlowThread[] {
  return records.flatMap(({ value }) => {
    const view = (value as { view?: unknown } | null)?.view ?? value;
    return isThread(view) ? [view] : [];
  });
}

function preview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > FLOW_PREVIEW_MAX_CHARS ? `${line.slice(0, FLOW_PREVIEW_MAX_CHARS - 1)}…` : line;
}



function messagePreview(text: string, attachments: readonly { name: string }[] | undefined): string {
  if (text.trim()) return text;
  const first = attachments?.[0]?.name;
  return first ? `\u{1F4CE} ${first}` : text;
}

function eventPreview(event: FlowEvent): string | null {
  switch (event.type) {
    case "message.posted":
      return messagePreview(event.payload.text, event.payload.attachments);
    case "card.posted":
      return flowCardSummary(event.payload.card);
    case "route.decided":
      return event.payload.label;
    default:
      return null;
  }
}





function eventAuthor(event: FlowEvent, members: readonly FlowMember[]): string | undefined {
  if (event.type !== "message.posted") return undefined;
  const actor = event.actor;
  if (actor.kind === "user") return "我";
  if (actor.kind !== "agent") return undefined;
  const name = members.find((m) => m.agentId === actor.agentId)?.name.trim();
  return name || undefined;
}






export function countsAsUnread(event: FlowEvent): boolean {
  if (event.type === "card.posted") return true;
  return event.type === "message.posted" && event.actor.kind !== "user";
}

export class FlowChannelService {
  private readonly pendingWelcomes = new Map<string, Promise<void>>();
  private readonly ledger: FlowLedger;
  readonly peerHistory: FlowPeerHistory;
  private readonly signals: FlowSignals;
  private readonly live: (channelId: string) => FlowLiveEvent[];
  private readonly newChannelId: () => string;
  private readonly forgetMemberMemory?: (channelId: string, agentId: string) => Promise<void>;
  private readonly listeners = new Set<(change: FlowSummaryChange) => void>();
  private readonly unsubscribe: () => void;
  private readonly botWork = new FlowBotWorkIndex();
  private botWorkReady?: Promise<void>;
  private threadsChangedDuringLoad?: Map<string, Set<string>>;
  private channelsRemovedDuringLoad?: Set<string>;

  constructor(deps: FlowChannelServiceDeps) {
    this.ledger = deps.ledger;
    this.peerHistory = new FlowPeerHistory(deps.ledger);
    this.signals = deps.signals;
    this.live = deps.liveValues ?? (() => []);
    this.newChannelId = deps.newChannelId ?? (() => `ch_${randomUUID()}`);
    this.forgetMemberMemory = deps.forgetMemberMemory;
    const offAppend = this.signals.onAppend((signal) => {
      for (const event of signal.events) {
        if (event.type !== "thread.created" && event.type !== "thread.updated") continue;
        const thread = event.payload.thread;
        const changed = this.threadsChangedDuringLoad;
        if (changed) {
          let ids = changed.get(signal.channelId);
          if (!ids) changed.set(signal.channelId, (ids = new Set()));
          ids.add(thread.id);
        }
        this.indexThreadWork(signal.channelId, thread);
      }
      void this.invalidate(signal.projectId, signal.channelId);
    });
    
    
    const offLive = this.signals.onLive((event) => {
      if (event.type !== "live.work") return;
      const changed = this.botWork.set(
        event.channelId,
        `member:${event.agentId}`,
        event.status === "working" ? event.agentId : undefined,
      );
      if (!changed) return;
      void this.ledger.getChannel(event.channelId).then(
        (channel) => {
          if (isUserVisibleFlowChannelKind(channel.kind)) this.emitSummary(channel.projectId, channel.id);
        },
        () => undefined,
      );
    });
    this.unsubscribe = () => {
      offAppend();
      offLive();
    };
  }

  private indexThreadWork(channelId: string, thread: FlowThread): void {
    this.botWork.set(channelId, `thread:${thread.id}`, thread.status === "running" ? thread.ownerAgentId : undefined);
  }

  private async loadBotThreadWork(): Promise<void> {
    const changed = this.threadsChangedDuringLoad = new Map<string, Set<string>>();
    const removed = this.channelsRemovedDuringLoad = new Set<string>();
    try {
      for (const channel of await this.ledger.listChannels()) {
        const records = await this.ledger.listMeta(channel.id, FLOW_THREAD_META_PREFIX).catch((error: unknown) => {
          if (error instanceof FlowLedgerError && error.code === "NOT_FOUND") return [];
          throw error;
        });
        if (removed.has(channel.id)) continue;
        const threads = threadViews(records);
        for (const thread of threads) {
          if (!changed.get(channel.id)?.has(thread.id)) this.indexThreadWork(channel.id, thread);
        }
      }
    } finally {
      this.threadsChangedDuringLoad = undefined;
      this.channelsRemovedDuringLoad = undefined;
    }
  }

  
  async observeBotWork(listener: (agentId: string, busy: boolean) => void, snapshot: (agentIds: string[]) => void): Promise<() => void> {
    this.botWorkReady ??= this.loadBotThreadWork().catch((error) => {
      this.botWorkReady = undefined;
      throw error;
    });
    await this.botWorkReady;
    snapshot(this.botWork.snapshot());
    return this.botWork.subscribe(listener);
  }

  dispose(): void {
    this.unsubscribe();
    this.listeners.clear();
  }

  
  onSummaryChange(listener: (change: FlowSummaryChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitSummary(projectId: string, channelId: string): void {
    for (const listener of [...this.listeners]) {
      try {
        listener({ projectId, channelId });
      } catch {
        
      }
    }
  }

  
  private invalidate(projectId: string, channelId: string): Promise<void> {
    return this.fanoutSummary(projectId, channelId);
  }

  private async fanoutSummary(projectId: string, channelId: string): Promise<void> {
    const channel = await this.ledger.getChannel(channelId).catch(() => null);
    if (!channel) return;
    if (isUserVisibleFlowChannelKind(channel.kind)) {
      this.emitSummary(projectId, channelId);
      return;
    }
    const ids = new Set<string>();
    const threads = threadViews(await this.ledger.listMeta<FlowThread>(channelId, FLOW_THREAD_META_PREFIX).catch(() => []));
    const owners = new Set(threads.map((thread) => thread.ownerAgentId));
    for (const ownerId of owners) {
      const directId = await findMemberDirectId(this.ledger, ownerId);
      if (directId) ids.add(directId);
    }
    for (const id of ids) this.emitSummary(projectId, id);
  }

  

  channel(channelId: string): Promise<FlowChannel> {
    return this.ledger.getChannel(channelId);
  }

  listChannels(projectId?: string): Promise<FlowChannel[]> {
    return this.ledger.listChannels(projectId);
  }

  
  async createChannel(request: FlowCreateChannelRequest, channelId?: string): Promise<FlowChannel> {
    const memberCap = request.memberCap ?? FLOW_DEFAULT_MEMBER_CAP;
    const members = request.members ?? [];
    if (members.length > memberCap) throw validation("members exceed memberCap.");
    if (request.kind === "direct" && members.length > 1) throw validation("A direct channel has at most one member.");
    if (new Set(members.map((m) => m.agentId)).size !== members.length) throw validation("Duplicate member agentId.");
    for (const member of members) validateMemberConfig(member);
    validateCharter(request.charter);
    const charter = request.charter?.trim();
    
    
    const kind = request.kind === "direct" ? "direct" : "container";
    const channel = await this.ledger.createChannel({
      channel: {
        id: channelId ?? this.newChannelId(),
        projectId: request.projectId,
        kind,
        name: request.name,
        memberCap,
        ...(charter ? { charter } : {}),
        ...(request.settings ? { settings: request.settings } : {}),
      },
      members: members.map((m): FlowMember => ({ agentId: m.agentId, ...compactMemberConfig(m), joinedSeq: 0 })),
    });
    if (members.length) this.signals.emitDirectoryChange(channel.projectId);
    await this.invalidate(request.projectId, channel.id);
    return channel;
  }

  async patchChannel(channelId: string, patch: FlowPatchChannelRequest): Promise<FlowChannel> {
    validateCharter(patch.charter);
    if (patch.memberCap !== undefined) {
      const members = await this.ledger.listMembers(channelId);
      if (patch.memberCap < members.length) throw validation("memberCap is below the current member count.");
    }
    const channel = await this.ledger.patchChannel(channelId, patch);
    if (patch.name !== undefined) this.signals.emitDirectoryChange(channel.projectId);
    await this.invalidate(channel.projectId, channel.id);
    return channel;
  }

  









  async deleteChannel(channelId: string, options: { force?: boolean } = {}): Promise<{ removed: string }> {
    const channel = await this.ledger.getChannel(channelId);
    if (!isCollaborationFlowChannelKind(channel.kind) && (await this.ledger.listMembers(channelId)).length > 0)
      throw validation("单聊随联系人一起删除：请删除这位成员。");
    const threads = await this.ledger.listMeta<FlowThread>(channelId, FLOW_THREAD_META_PREFIX);
    const active = threads.filter((record) => isThread(record.value) && flowThreadStatusActive(record.value.status)).length;
    if (active > 0 && !options.force) throw validation(`还有 ${active} 件事项在办，结束后才能解散。`);
    await this.ledger.deleteChannel(channelId);
    this.peerHistory.forgetContainer(channelId);
    this.signals.emitDirectoryChange(channel.projectId);
    this.channelsRemovedDuringLoad?.add(channelId);
    this.botWork.removeChannel(channelId);
    await this.invalidate(channel.projectId, channelId);
    return { removed: channelId };
  }

  







  async clearHistory(channelId: string): Promise<{ headSeq: number; floorSeq: number }> {
    const channel = await this.ledger.getChannel(channelId);
    if (channel.kind !== "direct") throw validation("只有单聊可以清空聊天记录；群组请解散后新建。");
    const threads = await this.ledger.listMeta<FlowThread>(channelId, FLOW_THREAD_META_PREFIX);
    const active = threads.filter((record) => isThread(record.value) && flowThreadStatusActive(record.value.status)).length;
    if (active > 0) throw validation(`还有 ${active} 件事项在办，结束后才能清空聊天记录。`);

    const failed = (step: string, cause: unknown): never => {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new FlowLedgerError(
        `${step}${detail ? `（${detail}）` : ""}`,
        cause instanceof FlowLedgerError ? cause.code : "UNAVAILABLE",
      );
    };

    
    const bot = (await this.ledger.listMembers(channelId))[0];
    const forget = this.forgetMemberMemory;
    if (bot && forget) {
      try {
        await forget(channelId, bot.agentId);
      } catch (error) {
        failed("清空聊天记录失败：bot 的记忆没能失效，聊天记录还在；重试会从头再来", error);
      }
    }
    
    try {
      await this.clearDigest(channelId);
    } catch (error) {
      failed("清空聊天记录失败：bot 已忘记之前的内容，但纪要没能清掉，消息也还在；重试会补上", error);
    }
    
    let page: { headSeq: number; floorSeq: number };
    try {
      await this.peerHistory.clearReceipts(channelId);
      page = await this.ledger.clearChannelHistory(channelId);
    } catch (error) {
      return failed("清空聊天记录失败：bot 已忘记、纪要已清，但消息没能清掉；重试会把消息补上", error);
    }
    
    await this.invalidate(channel.projectId, channelId);
    return page;
  }

  
  private async clearDigest(channelId: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await this.ledger.getMeta(channelId, FLOW_CHANNEL_DIGEST_KEY);
      if (!current) return;
      try {
        await this.ledger.putMeta(channelId, FLOW_CHANNEL_DIGEST_KEY, clearedDigest(new Date().toISOString()), current.version);
        return;
      } catch (error) {
        if (error instanceof FlowLedgerError && error.code === "VERSION_CONFLICT") continue;
        throw error;
      }
    }
    throw new FlowLedgerError("群纪要正忙，请重试。", "UNAVAILABLE");
  }

  async card(channelId: string, cardId: string): Promise<FlowCard | null> {
    return flowCardFromMeta((await this.ledger.getMeta<unknown>(channelId, flowCardMetaKey(cardId)))?.value);
  }

  

  members(channelId: string): Promise<FlowMember[]> {
    return this.ledger.listMembers(channelId);
  }

  









  async upsertMember(channelId: string, agentId: string, config: FlowMemberConfig): Promise<FlowMember> {
    if (!FLOW_AGENT_ID_PATTERN.test(agentId)) throw validation("agentId 只能包含字母、数字、下划线和连字符，最多 64 位。");
    const channel = await this.ledger.getChannel(channelId);
    validateMemberConfig(config);
    const members = await this.ledger.listMembers(channelId);
    const existing = members.find((m) => m.agentId === agentId);
    if (!existing && members.length >= channel.memberCap) throw validation("群成员已满，先移除一位或提高上限。");
    if (!existing && channel.kind === "direct" && members.length >= 1)
      throw validation("单聊只能有一位员工。");
    
    
    
    const stored = compactMemberConfig(config);
    delete stored.builtin;
    const member: FlowMember = {
      agentId,
      ...stored,
      ...(existing?.builtin ? { builtin: true } : {}),
      joinedSeq: existing?.joinedSeq ?? Math.max(0, channel.headSeq),
    };
    const fingerprint = flowMemberFingerprint(member);
    
    if (existing && flowMemberFingerprint(existing) === fingerprint) return existing;
    const result = await this.ledger.append(channelId, [
      {
        type: existing ? "member.updated" : "member.joined",
        actor: { kind: "system" },
        payload: { member },
        idempotencyKey: existing
          ? `member-updated:${agentId}:${channel.headSeq}:${fingerprint}`
          : `member:${agentId}:${fingerprint}`,
      },
    ]);
    await this.ledger.putMember(channelId, member);
    this.signals.emitDirectoryChange(channel.projectId);
    this.signals.emitAppend({ channelId, projectId: channel.projectId, events: result.events });
    return member;
  }

  
  async busyThread(channelId: string, agentId: string): Promise<FlowThread | null> {
    const threads = await this.ledger.listMeta<FlowThread>(channelId, FLOW_THREAD_META_PREFIX);
    return threads.map((r) => r.value).find((t) => isThread(t) && t.ownerAgentId === agentId && flowThreadStatusActive(t.status)) ?? null;
  }

  



  async removeMember(channelId: string, agentId: string): Promise<{ removed: string }> {
    const channel = await this.ledger.getChannel(channelId);
    const members = await this.ledger.listMembers(channelId);
    const member = members.find((m) => m.agentId === agentId);
    if (!member) throw new FlowLedgerError(`Member ${agentId} not found.`, "NOT_FOUND");
    const busy = await this.busyThread(channelId, agentId);
    if (busy) throw validation(`该员工还有进行中的事项：${busy.title}。先停掉或让它完成再移除。`);
    const result = await this.ledger.append(channelId, [
      {
        type: "member.left",
        actor: { kind: "system" },
        payload: { agentId },
        idempotencyKey: `member-left:${agentId}`,
      },
    ]);
    if (result.duplicates[0] !== true) {
      await this.ledger.removeMember(channelId, agentId);
      this.signals.emitDirectoryChange(channel.projectId);
      this.signals.emitAppend({ channelId, projectId: channel.projectId, events: result.events });
    }
    return { removed: agentId };
  }

  

  




  async postMessage(channelId: string, request: FlowPostMessageRequest): Promise<FlowPostMessageResponse> {
    
    await this.pendingWelcomes.get(channelId)?.catch(() => {});
    const channel = await this.ledger.getChannel(channelId);
    const attachments = request.attachments?.length ? request.attachments : undefined;
    if (!request.text.trim() && !attachments) throw validation("text must not be blank without an attachment.");
    if ((attachments?.length ?? 0) > FLOW_MESSAGE_MAX_ATTACHMENTS)
      throw validation(`一条消息最多带 ${FLOW_MESSAGE_MAX_ATTACHMENTS} 个附件。`);
    if (request.replyToThreadId !== undefined) {
      const linked = await this.ledger.getMeta<string>(channelId, delegatedThreadKey(request.replyToThreadId));
      const thread = await this.ledger.getMeta(linked?.value ?? channelId, flowThreadMetaKey(request.replyToThreadId));
      if (!thread) throw new FlowLedgerError(`Thread ${request.replyToThreadId} not found in channel.`, "NOT_FOUND");
      const [view] = threadViews([thread]);
      if (request.projectId && view?.projectId && request.projectId !== view.projectId)
        throw validation("所选工作区与事项的工作区不同。请切回该事项的工作区，或取消补充事项后发送。");
    }
    
    const options = compactMessageOptions(request.options);
    if (options) {
      let members = await this.ledger.listMembers(channelId);
      if (channel.kind === "direct" && options.mentionAgentIds?.some((id) => !members.some((m) => m.agentId === id)))
        members = [...(await directoryHoldings(this.ledger)).values()].map(canonicalDirectoryMember);
      validateMessageOptions(options, members);
    }
    if (channel.kind !== "direct") throw validation("不能向内部协作容器直接发用户消息。请在单聊里发言。");
    const messageId = `m_${request.clientMessageId}`;
    const result = await this.ledger.append(channelId, [
      {
        type: "message.posted",
        actor: { kind: "user" },
        payload: {
          messageId,
          clientMessageId: request.clientMessageId,
          text: request.text,
          ...(request.projectId ? { projectId: request.projectId } : {}),
          ...(attachments ? { attachments } : {}),
          ...(request.replyToThreadId !== undefined ? { replyToThreadId: request.replyToThreadId } : {}),
          ...(options ? { options } : {}),
        },
        idempotencyKey: `msg:${request.clientMessageId}`,
      },
    ]);
    const event = result.events[0];
    const duplicate = result.duplicates[0] === true;
    if (!duplicate) this.signals.emitAppend({ channelId, projectId: channel.projectId, events: result.events });
    return { seq: event.seq, messageId, duplicate };
  }

  
  welcomeDirect(channelId: string): Promise<void> {
    const pending = this.pendingWelcomes.get(channelId);
    if (pending) return pending;
    const work = this.appendDirectWelcome(channelId).finally(() => {
      if (this.pendingWelcomes.get(channelId) === work) this.pendingWelcomes.delete(channelId);
    });
    this.pendingWelcomes.set(channelId, work);
    return work;
  }

  private async appendDirectWelcome(channelId: string): Promise<void> {
    const channel = await this.ledger.getChannel(channelId);
    if (channel.kind !== "direct") return;
    const members = await this.ledger.listMembers(channelId);
    const member = members[0];
    if (!member) return;
    let before = channel.headSeq + 1;
    while (before > 1) {
      const page = await this.ledger.read({ channelId, before, limit: FLOW_SNAPSHOT_EVENT_LIMIT });
      
      
      if (page.floorSeq > 1) return;
      if (page.events.some((event) => event.type === "message.posted")) return;
      const oldest = page.events[0]?.seq;
      if (oldest === undefined || oldest <= page.floorSeq) break;
      before = oldest;
    }
    const result = await this.ledger.append(channelId, [{
      type: "message.posted",
      actor: { kind: "agent", agentId: member.agentId },
      payload: { messageId: `welcome_${channelId}`, text: `你好，我是${member.name}。有什么可以帮你？` },
      idempotencyKey: `welcome:${channelId}`,
    }]);
    if (!result.duplicates[0]) this.signals.emitAppend({ channelId, projectId: channel.projectId, events: result.events });
  }

  

  async snapshot(channelId: string): Promise<FlowSnapshot> {
    const channel = await this.ledger.getChannel(channelId);
    const [members, page, threadRecords, readSeq] = await Promise.all([
      this.ledger.listMembers(channelId),
      this.ledger.read({ channelId, before: channel.headSeq + 1, limit: FLOW_SNAPSHOT_EVENT_LIMIT }),
      this.ledger.listMeta<FlowThread>(channelId, FLOW_THREAD_META_PREFIX),
      this.readSeq(channelId),
    ]);
    if (!isUserVisibleFlowChannelKind(channel.kind)) {
      
      return {
        channel: { ...channel, headSeq: Math.max(channel.headSeq, page.headSeq) },
        members,
        threads: [],
        cards: [],
        events: [],
        headSeq: Math.max(channel.headSeq, page.headSeq),
        live: [],
        readSeq,
      };
    }
    const projection = await this.projectFromContainers(channelId, members);
    const ownEvents = page.events.filter(isUserVisibleFlowEvent);
    const cards = await this.referencedCards(channelId, [...ownEvents, ...projection.events]);
    const projectedCards = projection.cards.filter((card) => !cards.some((existing) => existing.cardId === card.cardId));
    return {
      channel: { ...channel, headSeq: Math.max(channel.headSeq, page.headSeq) },
      members,
      threads: snapshotThreads([...threadViews(threadRecords), ...projection.threads]),
      cards: [...cards, ...projectedCards],
      events: ownEvents,
      ...(projection.events.length ? { projectedEvents: projection.events } : {}),
      headSeq: Math.max(channel.headSeq, page.headSeq),
      live: [...this.live(channelId), ...projection.schedules],
      readSeq,
    };
  }

  private async referencedCards(channelId: string, events: FlowEvent[]): Promise<FlowCard[]> {
    const ids = new Set<string>();
    for (const event of events)
      if (event.type === "card.posted" || event.type === "card.updated") ids.add(event.payload.card.cardId);
    const records = await Promise.all([...ids].map((id) => this.ledger.getMeta<unknown>(channelId, flowCardMetaKey(id))));
    return records.flatMap((r) => {
      const card = flowCardFromMeta(r?.value);
      return card ? [card] : [];
    });
  }

  
  async history(channelId: string, query: { before?: number; limit?: number }): Promise<FlowEventsPage> {
    const before = query.before ?? (await this.ledger.getChannel(channelId)).headSeq + 1;
    const channel = await this.ledger.getChannel(channelId);
    if (!isUserVisibleFlowChannelKind(channel.kind)) return { events: [], hasMore: false };
    const page = await this.ledger.read({ channelId, before, limit: query.limit ?? FLOW_SNAPSHOT_EVENT_LIMIT });
    const oldest = page.events[0]?.seq;
    return { events: page.events.filter(isUserVisibleFlowEvent), hasMore: oldest !== undefined && oldest > Math.max(page.floorSeq, 1) };
  }

  
  async readAfter(channelId: string, after: number, limit: number): Promise<FlowReadResult> {
    const channel = await this.ledger.getChannel(channelId);
    const page = await this.ledger.read({ channelId, after, limit });
    if (isUserVisibleFlowChannelKind(channel.kind)) return page;
    return { ...page, events: [] };
  }

  async readSeq(channelId: string): Promise<number> {
    return readPositionSeq((await this.ledger.getMeta(channelId, FLOW_READ_META_KEY))?.value);
  }

  
  async markRead(channelId: string, seq: number): Promise<{ readSeq: number }> {
    const channel = await this.ledger.getChannel(channelId);
    const target = Math.min(Math.max(0, Math.floor(seq)), channel.headSeq);
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await this.ledger.getMeta(channelId, FLOW_READ_META_KEY);
      const currentSeq = readPositionSeq(current?.value);
      if (target <= currentSeq) return { readSeq: currentSeq };
      try {
        await this.ledger.putMeta<FlowReadPosition>(channelId, FLOW_READ_META_KEY, { seq: target }, current?.version ?? 0);
        await this.invalidate(channel.projectId, channelId);
        return { readSeq: target };
      } catch (error) {
        if (error instanceof FlowLedgerError && error.code === "VERSION_CONFLICT") continue;
        throw error;
      }
    }
    throw new FlowLedgerError("Read position is busy; retry.", "UNAVAILABLE");
  }

  

  async summary(channelId: string): Promise<FlowChannelSummary> {
    return this.summarize(await this.ledger.getChannel(channelId));
  }

  
  async channelSummaries(projectId?: string): Promise<FlowChannelSummary[]> {
    const channels = await this.ledger.listChannels(projectId);
    const visibles = channels.filter((channel) => isUserVisibleFlowChannelKind(channel.kind));
    const hidden = channels.filter((channel) => !isUserVisibleFlowChannelKind(channel.kind));
    const summaries = await Promise.all(visibles.map((channel) => this.summarize(channel)));
    const byId = new Map(summaries.map((summary) => [summary.channelId, summary]));
    for (const container of hidden) {
      await this.foldContainerSummary(container, byId);
    }
    const seen = new Set(summaries.map((summary) => summary.channelId));
    const extra = [...byId.values()].filter((summary) => !seen.has(summary.channelId));
    return [...summaries.map((summary) => byId.get(summary.channelId) ?? summary), ...extra];
  }

  



  private async foldContainerSummary(container: FlowChannel, visibles: Map<string, FlowChannelSummary>): Promise<void> {
    const threads = threadViews(await this.ledger.listMeta<FlowThread>(container.id, FLOW_THREAD_META_PREFIX));
    const page = await this.ledger.read({ channelId: container.id, before: container.headSeq + 1, limit: FLOW_SUMMARY_SCAN });
    const unanswered = unansweredEscalateAsks(page.events);
    if (!threads.length && !unanswered.length) return;
    const members = await this.ledger.listMembers(container.id);
    const memberById = new Map(members.map((member) => [member.agentId, member]));
    const counts = new Map<string, { active: number; running: number; waiting: number }>();
    const waitingFromThreads = new Set<string>();
    const bump = (directId: string, thread: FlowThread) => {
      const current = counts.get(directId) ?? { active: 0, running: 0, waiting: 0 };
      if (flowThreadStatusActive(thread.status)) current.active += 1;
      if (thread.status === "running") current.running += 1;
      if (flowThreadStatusNeedsYou(thread.status)) {
        current.waiting += 1;
        waitingFromThreads.add(thread.id);
      }
      counts.set(directId, current);
    };
    const ensureDirectOf = async (agentId: string, force: boolean): Promise<string | undefined> => {
      let directId = await findMemberDirectId(this.ledger, agentId);
      if (!directId && force) {
        const owner = memberById.get(agentId);
        if (owner) {
          directId = await ensureMemberDirect(this.ledger, {
            agentId: owner.agentId,
            projectId: container.projectId,
            member: owner,
          });
          if (directId && !visibles.has(directId)) {
            const created = await this.ledger.getChannel(directId);
            visibles.set(directId, await this.summarize(created));
          }
        }
      }
      return directId;
    };
    for (const thread of threads) {
      const directId = await ensureDirectOf(thread.ownerAgentId, flowThreadStatusNeedsYou(thread.status));
      if (directId) bump(directId, thread);
    }
    for (const ask of unanswered) {
      if (ask.threadId && waitingFromThreads.has(ask.threadId)) continue;
      const ownerId = ask.threadId
        ? (threads.find((thread) => thread.id === ask.threadId)?.ownerAgentId ?? ask.fromAgentId)
        : ask.fromAgentId;
      if (!ownerId) continue;
      const directId = await ensureDirectOf(ownerId, true);
      if (!directId) continue;
      const current = counts.get(directId) ?? { active: 0, running: 0, waiting: 0 };
      current.waiting += 1;
      counts.set(directId, current);
      if (ask.threadId) waitingFromThreads.add(ask.threadId);
    }
    for (const [directId, extra] of counts) {
      const summary = visibles.get(directId);
      if (!summary) continue;
      visibles.set(directId, {
        ...summary,
        activeThreads: summary.activeThreads + extra.active,
        runningThreads: (summary.runningThreads ?? 0) + extra.running,
        waitingThreads: (summary.waitingThreads ?? 0) + extra.waiting,
      });
    }
  }

  async memberPool(directId: string, member: FlowMember): Promise<Extract<FlowLiveEvent, { type: "live.member-pool" }>> {
    const pool = await this.projectFromContainers(directId, [member], false);
    return { type: "live.member-pool", channelId: directId, threads: snapshotThreads(pool.threads), schedules: pool.schedules };
  }

  private async projectFromContainers(directId: string, members: FlowMember[], includeTimeline = true): Promise<{
    threads: FlowThread[];
    cards: FlowCard[];
    events: FlowEvent[];
    schedules: FlowMemberSchedulesEvent[];
  }> {
    const agentIds = new Set(members.map((member) => member.agentId));
    const threads: FlowThread[] = [];
    const cards: FlowCard[] = [];
    const events: FlowEvent[] = [];
    const schedules = await Promise.all(members.map((m) => memberSchedulesEvent(this.ledger, directId, m.agentId, directId)));
    for (const channel of await this.ledger.listChannels()) {
      if (isUserVisibleFlowChannelKind(channel.kind) || channel.id === directId) continue;
      const containerMembers = await this.ledger.listMembers(channel.id);
      const containerIds = containerMembers.map((member) => member.agentId);
      if (!containerMembers.some((member) => agentIds.has(member.agentId))) continue;
      for (const agentId of containerIds.filter((id) => agentIds.has(id)))
        schedules.push(await memberSchedulesEvent(this.ledger, channel.id, agentId, directId));
      const containerThreads = threadViews(await this.ledger.listMeta<FlowThread>(channel.id, FLOW_THREAD_META_PREFIX));
      const owned = containerThreads.filter((thread) => agentIds.has(thread.ownerAgentId));
      threads.push(...owned);
      if (!includeTimeline) continue;
      const ownedIds = new Set(owned.map((thread) => thread.id));
      const page = await this.ledger.read({ channelId: channel.id, before: channel.headSeq + 1, limit: FLOW_SUMMARY_SCAN });
      for (const event of page.events) {
        const classified = classifyContainerEventForUser(event);
        if (classified.kind === "audit") continue;
        const forThis = [...agentIds].some((agentId) =>
          eventProjectsToDirect(event, { agentId, memberIds: containerIds }),
        );
        const threadId = classified.kind === "thread" ? classified.threadId : classified.kind === "direct" ? classified.threadId : undefined;
        const forOwnedItem = threadId ? ownedIds.has(threadId) : false;
        if (!forThis && !forOwnedItem) continue;
        events.push(event);
        if (event.type === "card.posted" || event.type === "card.updated") {
          const card = event.payload.card;
          if (!cards.some((existing) => existing.cardId === card.cardId)) cards.push(card);
        }
      }
      for (const thread of owned) {
        const extras = await this.referencedCards(channel.id, events.filter((event) => eventThreadId(event) === thread.id));
        for (const card of extras) if (!cards.some((existing) => existing.cardId === card.cardId)) cards.push(card);
      }
    }
    return { threads, cards, events, schedules: schedules.filter((event) => event.revision > 0) };
  }

  private async summarize(channel: FlowChannel): Promise<FlowChannelSummary> {
    const [page, readSeq, threads, members] = await Promise.all([
      this.ledger.read({ channelId: channel.id, before: channel.headSeq + 1, limit: FLOW_SUMMARY_SCAN }),
      this.readSeq(channel.id),
      this.ledger.listMeta<FlowThread>(channel.id, FLOW_THREAD_META_PREFIX),
      this.ledger.listMembers(channel.id),
    ]);
    const views = threadViews(threads);
    const byId = new Map(views.map((thread) => [thread.id, thread]));
    const visible = page.events.filter((event) => {
      if (!isUserVisibleFlowEvent(event)) return false;
      if (event.type !== "card.posted") return true;
      const card = event.payload.card;
      return !flowCardBelongsInThread(card, card.threadId ? byId.get(card.threadId) : undefined);
    });
    let last: { text: string; at: string; author?: string } | undefined;
    for (let i = visible.length - 1; i >= 0 && !last; i--) {
      const event = visible[i];
      const text = eventPreview(event);
      if (text !== null) last = { text, at: event.at, author: eventAuthor(event, members) };
    }
    const unread = visible.filter((e) => e.seq > readSeq && countsAsUnread(e)).length;
    return {
      channelId: channel.id,
      projectId: channel.projectId,
      name: channel.name,
      kind: channel.kind,
      headSeq: Math.max(channel.headSeq, page.headSeq),
      lastPreview: last ? preview(last.text) : "",
      ...(last?.author ? { lastAuthor: last.author } : {}),
      ...(last ? { lastAt: last.at } : {}),
      unread: Math.min(unread, FLOW_UNREAD_CAP),
      activeThreads: views.filter((t) => flowThreadStatusActive(t.status)).length,
      runningThreads: views.filter((t) => t.status === "running").length,
      workingMembers: this.live(channel.id).filter((e) => e.type === "live.work" && e.status === "working").length,
      waitingThreads: views.filter((t) => flowThreadStatusNeedsYou(t.status)).length,
    };
  }
}




export async function findMemberDirectId(ledger: FlowLedger, agentId: string): Promise<string | undefined> {
  for (const channel of await ledger.listChannels()) {
    if (!isUserVisibleFlowChannelKind(channel.kind)) continue;
    const members = await ledger.listMembers(channel.id);
    if (members.some((item) => item.agentId === agentId)) return channel.id;
  }
  return undefined;
}





export async function ensureMemberDirect(
  ledger: FlowLedger,
  input: { agentId: string; projectId: string; member: FlowMember },
): Promise<string> {
  const existing = await findMemberDirectId(ledger, input.agentId);
  if (existing) return existing;
  const pair = `direct|${input.agentId}`;
  const id = `flw_dm_${createHash("sha256").update(pair).digest("hex").slice(0, 16)}`;
  const already = await ledger.getChannel(id).catch(() => null);
  if (already) return already.id;
  const created = await ledger.createChannel({
    channel: {
      id,
      projectId: input.projectId,
      kind: "direct",
      name: input.member.name,
      memberCap: 1,
    },
    members: [{ ...input.member, agentId: input.agentId }],
  });
  return created.id;
}

export type FlowUserProjectionClass =
  | { kind: "direct"; agentId: string; threadId?: string }
  | { kind: "thread"; threadId: string }
  | { kind: "broadcast" }
  | { kind: "audit" };

function eventThreadId(event: FlowEvent): string | undefined {
  const payload = event.payload as { threadId?: unknown; replyToThreadId?: unknown; card?: { threadId?: unknown } };
  if (typeof payload.threadId === "string" && payload.threadId) return payload.threadId;
  if (typeof payload.replyToThreadId === "string" && payload.replyToThreadId) return payload.replyToThreadId;
  if (typeof payload.card?.threadId === "string" && payload.card.threadId) return payload.card.threadId;
  return undefined;
}

function isNegotiatingHandoffCard(event: FlowEvent): boolean {
  if (event.type !== "card.posted" && event.type !== "card.updated") return false;
  const card = event.payload.card as { kind?: string; state?: string };
  return card.kind === "handoff" && card.state === "open";
}

function eventFromAgentId(event: FlowEvent): string | undefined {
  const payload = event.payload as { fromAgentId?: unknown; card?: { data?: { fromAgentId?: unknown } } };
  if (typeof payload.fromAgentId === "string" && payload.fromAgentId) return payload.fromAgentId;
  const fromCard = payload.card?.data?.fromAgentId;
  if (typeof fromCard === "string" && fromCard) return fromCard;
  return undefined;
}






function isEscalateAskEvent(event: FlowEvent): event is FlowEventOf<"message.posted"> {
  if (event.type !== "message.posted") return false;
  if (event.actor.kind !== "system") return false;
  if (!isUserVisibleFlowEvent(event)) return false;
  const ask = event.payload.ask;
  return Array.isArray(ask) && ask.length > 0;
}

function escalateAskAnswered(messageId: string, events: readonly FlowEvent[]): boolean {
  const cardId = `ask:${messageId}`;
  for (const event of events) {
    if (event.type !== "card.posted" && event.type !== "card.updated") continue;
    if (event.payload.card.cardId !== cardId) continue;
    if (event.payload.card.state !== "open") return true;
  }
  return false;
}


function unansweredEscalateAsks(events: readonly FlowEvent[]): Array<{ threadId?: string; fromAgentId?: string; messageId: string }> {
  const open: Array<{ threadId?: string; fromAgentId?: string; messageId: string }> = [];
  for (const event of events) {
    if (!isEscalateAskEvent(event)) continue;
    const messageId = event.payload.messageId;
    if (escalateAskAnswered(messageId, events)) continue;
    const threadId = eventThreadId(event);
    const fromAgentId = eventFromAgentId(event);
    open.push({ messageId, ...(threadId ? { threadId } : {}), ...(fromAgentId ? { fromAgentId } : {}) });
  }
  return open;
}


export function classifyContainerEventForUser(event: FlowEvent): FlowUserProjectionClass {
  if (!isUserVisibleFlowEvent(event) || isNegotiatingHandoffCard(event)) return { kind: "audit" };
  const threadId = eventThreadId(event);
  const fromAgentId = eventFromAgentId(event);
  if (event.type === "message.posted") {
    if (event.actor.kind === "agent") {
      return { kind: "direct", agentId: event.actor.agentId, ...(threadId ? { threadId } : {}) };
    }
    if (event.actor.kind === "user") {
      return threadId ? { kind: "thread", threadId } : { kind: "broadcast" };
    }
    if (isEscalateAskEvent(event)) {
      if (threadId) return { kind: "thread", threadId };
      if (fromAgentId) return { kind: "direct", agentId: fromAgentId };
    }
    return { kind: "audit" };
  }
  if (threadId) return { kind: "thread", threadId };
  if ((event.type === "card.posted" || event.type === "card.updated") && event.payload.card.kind === "choice" && fromAgentId) {
    return { kind: "direct", agentId: fromAgentId };
  }
  return { kind: "audit" };
}

export function eventProjectsToDirect(
  event: FlowEvent,
  input: { agentId: string; memberIds: readonly string[] },
): boolean {
  const classified = classifyContainerEventForUser(event);
  if (classified.kind === "audit") return false;
  if (classified.kind === "broadcast") return input.memberIds.includes(input.agentId);
  if (classified.kind === "direct") return classified.agentId === input.agentId;
  if (classified.kind === "thread") return false;
  return false;
}


export function snapshotThreads(threads: FlowThread[]): FlowThread[] {
  const open = threads.filter((t) => t.status !== "completed");
  const completed = threads
    .filter((t) => t.status === "completed")
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    .slice(0, FLOW_RECENT_COMPLETED_THREADS);
  return [...open, ...completed];
}
