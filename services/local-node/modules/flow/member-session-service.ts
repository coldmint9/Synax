










import { createHash } from "node:crypto";
import type { FlowChannel, FlowMember } from "../../../../packages/contracts/flow.js";
import { flowMemberPermissionTier } from "../../../../packages/contracts/flow.js";
import { resolveFlowThreadMode } from "./decision-applier.js";
import { classifyRuntimeError, describeError, type FlowRuntimePort } from "./delivery-adapter.js";
import { CLEARED_HANDOVER_TEXT, renderMemberHandover, type FlowMemberHandover } from "./member-handover-policy.js";
import { findMemberDirectId } from "./channel-service.js";
import { memberInboxKey, type FlowMemberInbox } from "./member-inbox-service.js";
import { memberSessionRotation, type FlowMemberRotation } from "./member-turn-policy.js";
import type { FlowThreadRepository } from "./thread-repository.js";

export const FLOW_MEMBER_SESSION_PREFIX = "ars_flow_member_";
export const memberSessionKey = (agentId: string) => `member-session:${agentId}`;

export interface FlowMemberSessionRecord {
  agentId: string;
  sessionId: string;
  epoch: number;
  fingerprint: string;
  projectId?: string;
  created: boolean;
  
  turns: number;
  error?: string;
  




  retired: string[];
  
  handover?: FlowMemberHandover;
}


const HANDOVER_SCAN_EVENTS = 200;

export function memberSessionId(channelId: string, agentId: string, epoch: number): string {
  const hash = createHash("sha256").update(`${channelId}|${agentId}`).digest("hex").slice(0, 16);
  return `${FLOW_MEMBER_SESSION_PREFIX}${hash}_${epoch}`;
}





export const FLOW_MEMBER_SESSION_SHAPE = 7;


export function memberFingerprint(member: FlowMember): string {
  const shape = [
    FLOW_MEMBER_SESSION_SHAPE, member.name, member.instructions ?? "", member.model ?? "", member.reasoningEffort ?? "",
    flowMemberPermissionTier(member), [...(member.skillIds ?? [])].sort(), [...(member.mcpServerIds ?? [])].sort(),
    member.role, member.capabilities,
  ];
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 16);
}

export interface FlowMemberSessionDeps {
  repo: FlowThreadRepository;
  runtime: FlowRuntimePort;
  defaultProfileId: string;
  onError?: (scope: string, error: unknown) => void;
  now?: () => string;
}

export class FlowMemberSessionService {
  constructor(private readonly deps: FlowMemberSessionDeps) {}

  get(channelId: string, agentId: string): Promise<FlowMemberSessionRecord | null> {
    return this.deps.repo.read<FlowMemberSessionRecord>(channelId, memberSessionKey(agentId));
  }

  async list(channelId: string): Promise<FlowMemberSessionRecord[]> {
    return (await this.deps.repo.ledger.listMeta<FlowMemberSessionRecord>(channelId, "member-session:")).map((r) => r.value);
  }

  



  async ensure(input: {
    channel: FlowChannel;
    member: FlowMember;
    projectId?: string;
  }): Promise<FlowMemberSessionRecord> {
    const { channel, member } = input;
    const projectId = input.projectId ?? channel.projectId;
    const fingerprint = memberFingerprint(member);
    let record = await this.get(channel.id, member.agentId);
    let rotation: FlowMemberRotation = null;
    if (record?.created) {
      const runtime = this.deps.runtime;
      const contextUsage = runtime.contextUsage ? await runtime.contextUsage(record.sessionId).catch(() => null) : undefined;
      const contextRatio = contextUsage === undefined ? await runtime.contextRatio?.(record.sessionId).catch(() => null) : undefined;
      rotation = memberSessionRotation({ contextUsage, contextRatio, turns: record.turns, sessionFingerprint: record.fingerprint, currentFingerprint: fingerprint });
      const session = await this.deps.runtime.getSession(record.sessionId);
      if (!session) rotation = "context";
    }
    if (record && (record.projectId ?? channel.projectId) !== projectId) rotation = "workspace";
    if (!record || rotation) {
      const epoch = record ? record.epoch + 1 : 1;
      const next: FlowMemberSessionRecord = {
        agentId: member.agentId,
        sessionId: memberSessionId(channel.id, member.agentId, epoch),
        epoch,
        fingerprint,
        projectId,
        created: false,
        turns: 0,
        retired: record ? [...record.retired, record.sessionId].slice(-20) : [],
      };
      if (record && rotation && rotation !== "workspace") {
        const handover = await this.handover(channel.id, member.agentId, record.sessionId, rotation, epoch);
        if (handover) next.handover = handover;
      }
      record = (await this.deps.repo.mutate<FlowMemberSessionRecord>(channel.id, memberSessionKey(member.agentId), (current) => {
        if (current && current.epoch >= epoch) return undefined;
        return next;
      })) ?? next;
    }
    if (!record.created) record = await this.create(channel, member, record);
    return record;
  }

  















  async forget(channelId: string, agentId: string): Promise<FlowMemberSessionRecord | null> {
    const current = await this.get(channelId, agentId);
    if (!current) return null;
    const epoch = current.epoch + 1;
    const next: FlowMemberSessionRecord = {
      agentId: current.agentId,
      sessionId: memberSessionId(channelId, agentId, epoch),
      epoch,
      
      
      fingerprint: current.fingerprint,
      projectId: current.projectId,
      created: false,
      turns: 0,
      
      
      retired: current.retired.slice(-20),
      handover: {
        epoch,
        previousSessionId: current.sessionId,
        reason: "cleared",
        text: CLEARED_HANDOVER_TEXT,
        at: this.deps.now?.() ?? new Date().toISOString(),
      },
    };
    const stored = await this.deps.repo.mutate<FlowMemberSessionRecord>(channelId, memberSessionKey(agentId), (latest) =>
      !latest || latest.epoch >= epoch ? undefined : next,
    );
    
    
    if (stored?.sessionId !== next.sessionId) return stored;
    const runtime = this.deps.runtime;
    if (!runtime.deleteSession) return stored;
    
    
    
    
    
    
    
    const ids = [
      ...new Set([
        ...Array.from({ length: current.epoch }, (_, index) => memberSessionId(channelId, agentId, index + 1)),
        ...current.retired,
      ]),
    ];
    for (const sessionId of ids) await runtime.deleteSession(sessionId);
    
    
    const cleared = await this.deps.repo.mutate<FlowMemberSessionRecord>(channelId, memberSessionKey(agentId), (latest) =>
      latest && latest.epoch === epoch && latest.sessionId === next.sessionId ? { ...latest, retired: [] } : undefined,
    );
    return cleared ?? stored;
  }

  



  private async handover(channelId: string, agentId: string, previousSessionId: string, reason: NonNullable<FlowMemberRotation>, epoch: number): Promise<FlowMemberHandover | null> {
    try {
      const directId = await findMemberDirectId(this.deps.repo.ledger, agentId);
      const [page, directPage, inbox] = await Promise.all([
        this.deps.repo.ledger.read({ channelId, before: Number.MAX_SAFE_INTEGER, limit: HANDOVER_SCAN_EVENTS }),
        directId && directId !== channelId
          ? this.deps.repo.ledger.read({ channelId: directId, before: Number.MAX_SAFE_INTEGER, limit: HANDOVER_SCAN_EVENTS })
          : Promise.resolve({ events: [] }),
        this.deps.repo.read<FlowMemberInbox>(channelId, memberInboxKey(agentId)),
      ]);
      const ownPosts = [...directPage.events, ...page.events].flatMap((e) =>
        e.type === "message.posted" && e.actor.kind === "agent" && e.actor.agentId === agentId && e.payload.text.trim() ? [e.payload.text] : []);
      const recentInbox = (inbox?.entries ?? []).filter((entry) => entry.index <= inbox!.deliveredThrough);
      return {
        epoch,
        previousSessionId,
        reason,
        text: renderMemberHandover({ reason, previousSessionId, ownPosts, recentInbox }),
        at: this.deps.now?.() ?? new Date().toISOString(),
      };
    } catch (error) {
      this.deps.onError?.(`member handover ${agentId}`, error);
      return null;
    }
  }

  private async create(channel: FlowChannel, member: FlowMember, record: FlowMemberSessionRecord): Promise<FlowMemberSessionRecord> {
    
    const skills = [...new Set(member.skillIds ?? [])].slice(0, 20);
    const mcp = [...new Set(member.mcpServerIds ?? [])].slice(0, 32);
    try {
      await this.deps.runtime.createSession({
        sessionId: record.sessionId,
        projectId: record.projectId ?? channel.projectId,
        profileId: member.profileId ?? this.deps.defaultProfileId,
        prompt: `${member.name} · ${channel.name}`,
        metadata: {
          flow: {
            role: "member",
            channelId: channel.id,
            channelKind: channel.kind,
            channelName: channel.name,
            agentId: member.agentId,
            memberName: member.name,
            epoch: record.epoch,
          },
        },
        config: {
          permissionTier: flowMemberPermissionTier(member),
          
          
          mode: resolveFlowThreadMode(member, undefined, undefined, "member"),
          ...(member.model ? { model: member.model } : {}),
          ...(member.reasoningEffort ? { reasoningEffort: member.reasoningEffort } : {}),
          ...(skills.length ? { skillIds: skills } : {}),
          ...(mcp.length ? { mcpServerIds: mcp } : {}),
        },
      });
    } catch (error) {
      const reason = describeError(error);
      if (classifyRuntimeError(error) === "definite")
        await this.deps.repo.mutate<FlowMemberSessionRecord>(channel.id, memberSessionKey(member.agentId), (current) =>
          current && current.sessionId === record.sessionId ? { ...current, error: reason } : undefined);
      throw error;
    }
    return (await this.deps.repo.mutate<FlowMemberSessionRecord>(channel.id, memberSessionKey(member.agentId), (current) =>
      current && current.sessionId === record.sessionId ? { ...current, created: true, error: undefined } as FlowMemberSessionRecord : undefined)) ?? { ...record, created: true };
  }

  async countTurn(channelId: string, agentId: string, sessionId: string): Promise<void> {
    await this.deps.repo.mutate<FlowMemberSessionRecord>(channelId, memberSessionKey(agentId), (current) =>
      current && current.sessionId === sessionId ? { ...current, turns: current.turns + 1 } : undefined);
  }
}
