













import {
  FLOW_BUILTIN_MEMBER_AGENT_ID,
  FLOW_BUILTIN_MEMBER_NAME,
  type FlowMember,
  type FlowMemberConfig,
} from "../../../../packages/contracts/flow.js";
import type { FlowChannelService } from "./channel-service.js";






export const FLOW_BUILTIN_MEMBER_CONFIG: FlowMemberConfig = {
  name: FLOW_BUILTIN_MEMBER_NAME,
  role: "统筹",
  hue: 205,
  shape: "cloud",
  permissionTier: "unrestricted",
  mode: "auto",
  builtin: true,
};

export interface FlowBuiltinMemberDeps {
  channels: () => FlowChannelService;
  deletion?: { recorded(): Promise<boolean>; record(): Promise<void> };
  



  workspaceProjectId: () => string | null | undefined;
}

export class FlowBuiltinMemberService {
  
  private queue: Promise<unknown> = Promise.resolve();

  private disabled = false;

  constructor(private readonly deps: FlowBuiltinMemberDeps) {}

  



  ensure(): Promise<FlowMember | null> {
    const run = this.queue.then(() => this.seed());
    
    this.queue = run.catch(() => undefined);
    return run;
  }

  async disableSeed(): Promise<void> {
    await this.deps.deletion?.record();
    this.disabled = true;
  }

  private async seed(): Promise<FlowMember | null> {
    if (this.disabled) return null;
    const existing = await this.find();
    if (existing) return existing;
    if (this.disabled || await this.deps.deletion?.recorded()) {
      this.disabled = true;
      return null;
    }
    const service = this.deps.channels();
    const channel = await service.createChannel({
      kind: "direct",
      name: FLOW_BUILTIN_MEMBER_NAME,
      
      projectId: this.deps.workspaceProjectId() ?? "",
      memberCap: 1,
      members: [{ agentId: FLOW_BUILTIN_MEMBER_AGENT_ID, ...FLOW_BUILTIN_MEMBER_CONFIG }],
    });
    const member = (await service.members(channel.id)).find((m) => m.agentId === FLOW_BUILTIN_MEMBER_AGENT_ID);
    if (!member) throw new Error(`内置成员 ${FLOW_BUILTIN_MEMBER_AGENT_ID} 创建失败。`);
    return member;
  }

  
  private async find(): Promise<FlowMember | null> {
    const service = this.deps.channels();
    for (const channel of await service.listChannels()) {
      const member = (await service.members(channel.id)).find((m) => m.agentId === FLOW_BUILTIN_MEMBER_AGENT_ID);
      if (member) return member;
    }
    return null;
  }
}
