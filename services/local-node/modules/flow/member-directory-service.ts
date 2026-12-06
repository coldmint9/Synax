



















import { createHash, randomUUID } from "node:crypto";
import { FLOW_BUILTIN_MEMBER_AGENT_ID, FLOW_MEMBER_SHAPES, flowMemberPermissionTier, randomFlowMemberShape } from "../../../../packages/contracts/flow.js";
import type {
  FlowChannel,
  FlowCreateChannelRequest,
  FlowCreateMemberRequest,
  FlowCreateMemberResponse,
  FlowDirectoryEntry,
  FlowMember,
  FlowMemberConfig,
} from "../../../../packages/contracts/flow.js";
import type { FlowRecruitMembers } from "../../../../packages/contracts/flow-recruitment.js";
import { canonicalDirectoryMember, directoryHoldings, type Holding } from "./member-directory-index.js";
import { validateMemberConfig, type FlowChannelService } from "./channel-service.js";
import { FlowLedgerError } from "./flow-ports.js";
import type { FlowBuiltinMemberService } from "./member-builtin-service.js";

export interface FlowMemberDirectoryDeps {
  channels: () => FlowChannelService;
  newAgentId?: () => string;
  



  builtin?: Pick<FlowBuiltinMemberService, "ensure" | "disableSeed">;
}


function newMemberConfig(config: FlowMemberConfig): FlowMemberConfig {
  return config.shape === undefined ? { ...config, shape: randomFlowMemberShape() } : config;
}

const configOf = ({ agentId: _agentId, joinedSeq: _joinedSeq, ...config }: FlowMember): FlowMemberConfig => config;

function entryOf(holdings: readonly Holding[]): FlowDirectoryEntry {
  const { joinedSeq: _joinedSeq, ...member } = canonicalDirectoryMember(holdings);
  const direct = holdings.find((h) => h.channel.kind === "direct");
  return {
    member,
    channels: holdings.map(({ channel }) => ({ channelId: channel.id, name: channel.name, kind: channel.kind })),
    ...(direct ? { directChannelId: direct.channel.id } : {}),
  };
}

export class FlowMemberDirectoryService {
  private readonly edits = new Map<string, Promise<unknown>>();
  private readonly newAgentId: () => string;

  constructor(private readonly deps: FlowMemberDirectoryDeps) {
    this.newAgentId = deps.newAgentId ?? (() => `ag_${randomUUID().replaceAll("-", "").slice(0, 12)}`);
  }

  private holdings(): Promise<Map<string, Holding[]>> {
    const service = this.deps.channels();
    return directoryHoldings({ listChannels: () => service.listChannels(), listMembers: (id) => service.members(id) });
  }

  private async holdingsOf(agentId: string): Promise<Holding[]> {
    const list = (await this.holdings()).get(agentId);
    if (!list?.length) throw new FlowLedgerError(`Member ${agentId} not found.`, "NOT_FOUND");
    return list;
  }

  async list(): Promise<FlowDirectoryEntry[]> {
    await this.ensureBuiltin();
    return [...(await this.holdings()).values()]
      .map(entryOf)
      
      
      .sort(
        (a, b) =>
          Number(!!b.member.builtin) - Number(!!a.member.builtin) ||
          a.member.name.localeCompare(b.member.name) ||
          a.member.agentId.localeCompare(b.member.agentId),
      );
  }

  
  private async ensureBuiltin(): Promise<void> {
    try {
      await this.deps.builtin?.ensure();
    } catch {
      
    }
  }

  
  async create(request: FlowCreateMemberRequest): Promise<FlowCreateMemberResponse> {
    validateMemberConfig(request.config);
    const taken = await this.holdings();
    let agentId = this.newAgentId();
    for (let i = 0; taken.has(agentId) && i < 8; i += 1) agentId = this.newAgentId();
    if (taken.has(agentId)) throw new FlowLedgerError("无法分配员工 id，请重试。", "VALIDATION");
    return this.createDirect({ ...request, config: newMemberConfig(request.config) }, agentId);
  }

  async recruit(projectId: string, creator: FlowMember, batch: FlowRecruitMembers) {
    if (new Set(batch.members.map((member) => member.name)).size !== batch.members.length)
      throw new FlowLedgerError("同一批成员的名字必须不同。", "VALIDATION");
    const members = [];
    for (const spec of batch.members) {
      
      const key = JSON.stringify([projectId, creator.agentId, batch.batchId, spec.name]);
      const directKey = createHash("sha256").update(key).digest("hex").slice(0, 32);
      
      
      const specKey = JSON.stringify([directKey, spec.role, spec.instructions ?? ""]);
      const agentId = `ag_${createHash("sha256").update(specKey).digest("hex").slice(0, 32)}`;
      const config: FlowMemberConfig = {
        ...spec,
        hue: parseInt(directKey.slice(0, 4), 16) % 360,
        shape: FLOW_MEMBER_SHAPES[parseInt(directKey.slice(4, 12), 16) % FLOW_MEMBER_SHAPES.length],
        permissionTier: flowMemberPermissionTier(creator),
      };
      const { member, channel } = await this.createDirect({ projectId, config }, agentId, `flw_dm_${directKey}`);
      members.push({ agentId: member.agentId, name: member.name, directChannelId: channel.id });
    }
    return { members };
  }

  private async createDirect(request: FlowCreateMemberRequest, agentId: string, channelId?: string): Promise<FlowCreateMemberResponse> {
    const service = this.deps.channels();
    const channel = await service.createChannel({
      kind: "direct",
      name: request.config.name.trim(),
      
      
      projectId: request.projectId ?? "",
      memberCap: 1,
      members: [{ agentId, ...request.config }],
    }, channelId);
    const member = (await service.members(channel.id)).find((m) => m.agentId === agentId);
    if (!member && channelId) throw new FlowLedgerError("这个批次的同名成员已按其他配置创建。", "IDEMPOTENCY_CONFLICT");
    if (!member) throw new FlowLedgerError(`Member ${agentId} not found.`, "NOT_FOUND");
    return { member, channel };
  }

  
  async update(agentId: string, config: FlowMemberConfig): Promise<FlowMember> {
    return this.edit(agentId, () => config);
  }

  patch(agentId: string, changes: Partial<FlowMemberConfig>): Promise<FlowMember> {
    return this.edit(agentId, member => ({ ...configOf(member), ...changes }));
  }

  private async edit(agentId: string, configure: (member: FlowMember) => FlowMemberConfig): Promise<FlowMember> {
    return this.withMemberEdit(agentId, async () => {
      const holdings = await this.holdingsOf(agentId);
      const current = canonicalDirectoryMember(holdings);
      const config = configure(current);
      validateMemberConfig(config);
      return await this.write(agentId, config, holdings) ?? current;
    });
  }

  private async withMemberEdit<T>(agentId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.edits.get(agentId) ?? Promise.resolve();
    const pending = previous.then(work, work);
    this.edits.set(agentId, pending);
    try {
      return await pending;
    } finally {
      if (this.edits.get(agentId) === pending) this.edits.delete(agentId);
    }
  }

  





  async put(channelId: string, agentId: string, config: FlowMemberConfig): Promise<FlowMember> {
    return this.withMemberEdit(agentId, async () => {
      validateMemberConfig(config);
      const existing = (await this.holdings()).get(agentId) ?? [];
      const others = existing.filter((h) => h.channel.id !== channelId);
      const member = await this.deps.channels().upsertMember(channelId, agentId, existing.length ? config : newMemberConfig(config));
      const channel = await this.deps.channels().channel(channelId);
      await this.renameDirect(channel, member.name);
      await this.write(agentId, config, others);
      return member;
    });
  }

  
  async join(channelId: string, agentId: string): Promise<FlowMember> {
    return this.withMemberEdit(agentId, async () => {
      const holdings = await this.holdingsOf(agentId);
      const here = holdings.find((h) => h.channel.id === channelId);
      if (here) return here.member;
      return this.deps.channels().upsertMember(channelId, agentId, configOf(canonicalDirectoryMember(holdings)));
    });
  }

  
  async openDirect(agentId: string, projectId = ""): Promise<FlowChannel> {
    return this.withMemberEdit(agentId, async () => {
      const holdings = await this.holdingsOf(agentId);
      const direct = holdings.find((h) => h.channel.kind === "direct");
      if (direct) return direct.channel;
      const member = canonicalDirectoryMember(holdings);
      return this.deps.channels().createChannel({
        kind: "direct",
        name: member.name,
        projectId,
        memberCap: 1,
        members: [{ agentId, ...configOf(member) }],
      });
    });
  }

  




  async remove(agentId: string): Promise<{ removed: string }> {
    return this.withMemberEdit(agentId, async () => {
      const holdings = await this.holdingsOf(agentId);
      const service = this.deps.channels();
      for (const { channel } of holdings) {
        const busy = await service.busyThread(channel.id, agentId);
        if (busy) throw new FlowLedgerError(`该员工在「${channel.name}」还有进行中的事项：${busy.title}。先停掉或让它完成再删除。`, "VALIDATION");
      }
      if (agentId === FLOW_BUILTIN_MEMBER_AGENT_ID) await this.deps.builtin?.disableSeed();
      for (const { channel } of holdings) {
        await service.removeMember(channel.id, agentId);
        if (channel.kind === "direct") await service.deleteChannel(channel.id);
      }
      return { removed: agentId };
    });
  }

  
  async createChannel(request: FlowCreateChannelRequest): Promise<FlowChannel> {
    if (!request.members?.length) return this.deps.channels().createChannel(request);
    const holdings = await this.holdings();
    const members = request.members.map((m) => {
      const known = holdings.get(m.agentId);
      const config = known?.length ? configOf(canonicalDirectoryMember(known)) : newMemberConfig(m);
      return { ...config, agentId: m.agentId };
    });
    return this.deps.channels().createChannel({ ...request, members });
  }

  private async write(agentId: string, config: FlowMemberConfig, holdings: readonly Holding[]): Promise<FlowMember | null> {
    let first: FlowMember | null = null;
    for (const { channel } of holdings) {
      const member = await this.deps.channels().upsertMember(channel.id, agentId, config);
      first ??= member;
      await this.renameDirect(channel, member.name);
    }
    return first;
  }

  
  private async renameDirect(channel: FlowChannel, name: string): Promise<void> {
    if (channel.kind === "direct" && channel.name !== name) await this.deps.channels().patchChannel(channel.id, { name });
  }
}
