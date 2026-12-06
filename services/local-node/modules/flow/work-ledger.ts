













import { createHash } from "node:crypto";
import type { FlowRouteMode } from "./router-policy.js";
import type { FlowThreadRepository } from "./thread-repository.js";

export interface FlowWorkRecord {
  workId: string;
  channelId: string;
  
  messageIds: string[];
  
  focus?: string;
  
  mode?: FlowRouteMode;
  ownerAgentId: string;
  
  execution?: { channelId: string; agentId: string };
  



  projectId?: string;
  
  epoch: number;
  
  threadId?: string;
  createdAt: string;
  updatedAt: string;
}

export const delegatedThreadPrefix = "delegated-thread:";
export const delegatedThreadKey = (threadId: string) => `${delegatedThreadPrefix}${threadId}`;

export const workKey = (workId: string) => `work:${workId}`;


export const workRouteKey = (workId: string) => `work:${workId}`;





export function flowWorkId(channelId: string, messageIds: readonly string[], focus?: string): string {
  const ids = [...new Set(messageIds.filter(Boolean))].sort().join(",");
  const topic = (focus ?? "").trim();
  return createHash("sha256").update(`${channelId}|${ids}|${topic}`).digest("hex").slice(0, 24);
}

export interface FlowWorkAssignment {
  
  created: boolean;
  work: FlowWorkRecord;
}

export type FlowWorkClaim = { ok: true; work: FlowWorkRecord } | { ok: false; work: FlowWorkRecord };

export class FlowWorkLedger {
  private readonly now: () => string;

  constructor(private readonly repo: FlowThreadRepository, now?: () => string) {
    this.now = now ?? (() => new Date().toISOString());
  }

  get(channelId: string, workId: string): Promise<FlowWorkRecord | null> {
    return this.repo.read<FlowWorkRecord>(channelId, workKey(workId));
  }

  



  async assign(input: {
    channelId: string;
    workId: string;
    messageIds: readonly string[];
    focus?: string;
    mode?: FlowRouteMode;
    ownerAgentId: string;
    projectId?: string;
  }): Promise<FlowWorkAssignment> {
    let created = false;
    const work = await this.repo.mutate<FlowWorkRecord>(input.channelId, workKey(input.workId), (current) => {
      created = false;
      if (current) return undefined;
      created = true;
      return this.fresh(input.channelId, input.workId, input.ownerAgentId, input.messageIds, input.focus, input.projectId, input.mode);
    });
    if (!work) throw new Error(`Work ${input.workId} disappeared while assigning.`);
    return { created, work };
  }

  



  async claim(input: {
    channelId: string;
    workId: string;
    agentId: string;
    messageIds?: readonly string[];
    focus?: string;
    projectId?: string;
  }): Promise<FlowWorkClaim> {
    let claim: FlowWorkClaim | undefined;
    const work = await this.repo.mutate<FlowWorkRecord>(input.channelId, workKey(input.workId), (current) => {
      if (!current) {
        claim = { ok: true, work: this.fresh(input.channelId, input.workId, input.agentId, input.messageIds ?? [], input.focus, input.projectId) };
        return claim.work;
      }
      claim = current.ownerAgentId === input.agentId ? { ok: true, work: current } : { ok: false, work: current };
      return undefined;
    });
    if (!claim) throw new Error(`Work ${input.workId} disappeared while claiming.`);
    void work;
    return claim;
  }

  async reserveExecution(channelId: string, workId: string, from: string, to: { channelId: string; agentId: string }) {
    const work = await this.repo.mutate<FlowWorkRecord>(channelId, workKey(workId), (current) =>
      current?.ownerAgentId === from && !current.threadId && !current.execution
        ? { ...current, execution: to, updatedAt: this.now() } : undefined);
    if (!work?.execution || work.ownerAgentId !== from) throw new Error("事项已启动或已移交。");
    return work.execution;
  }

  linkDelegatedThread(origin: string, threadId: string, channelId: string) {
    return this.repo.mutate<string>(origin, delegatedThreadKey(threadId), (current) => current ? undefined : channelId);
  }

  delegatedChannel(origin: string, threadId: string) {
    return this.repo.read<string>(origin, delegatedThreadKey(threadId));
  }

  



  transfer(channelId: string, workId: string, ownerAgentId: string): Promise<FlowWorkRecord | null> {
    return this.repo.mutate<FlowWorkRecord>(channelId, workKey(workId), (current) => {
      if (!current || current.ownerAgentId === ownerAgentId) return undefined;
      return { ...current, ownerAgentId, epoch: current.epoch + 1, updatedAt: this.now() };
    });
  }

  



  bindThread(channelId: string, workId: string, threadId: string): Promise<FlowWorkRecord | null> {
    return this.repo.mutate<FlowWorkRecord>(channelId, workKey(workId), (current) => {
      if (!current || current.threadId === threadId) return undefined;
      if (current.threadId) return undefined;
      return { ...current, threadId, updatedAt: this.now() };
    });
  }

  private fresh(
    channelId: string,
    workId: string,
    ownerAgentId: string,
    messageIds: readonly string[],
    focus?: string,
    projectId?: string,
    mode?: FlowRouteMode,
  ): FlowWorkRecord {
    const at = this.now();
    const topic = focus?.trim();
    const workspace = projectId?.trim();
    return {
      workId,
      channelId,
      messageIds: [...new Set(messageIds.filter(Boolean))].sort(),
      ...(topic ? { focus: topic } : {}),
      ...(mode ? { mode } : {}),
      ...(workspace ? { projectId: workspace } : {}),
      ownerAgentId,
      epoch: 1,
      createdAt: at,
      updatedAt: at,
    };
  }
}
