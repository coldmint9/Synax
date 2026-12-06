







import { createHash } from "node:crypto";
import type { FlowMember } from "../../../../packages/contracts/flow.js";
import { liveRelay, relayStep, type FlowRelayChain } from "./collaboration-policy.js";
import type { FlowMemberInboxItem, FlowMemberInboxService } from "./member-inbox-service.js";
import { FlowVoiceError } from "./member-voice.js";
import type { FlowPeerTarget } from "./peer-message-service.js";
import type { FlowThreadRepository } from "./thread-repository.js";

export const FLOW_RELAY_CHAINS_KEY = "relay-chains";
const CHAINS_KEPT = 20;

export interface FlowRelayInput {
  to?: FlowPeerTarget;
  rounds?: number;
  stop?: boolean;
}


export type FlowRelayStamp = { chainId: string; round: number; rounds: number; next?: string };

export interface FlowRelayDeps {
  repo: FlowThreadRepository;
  inbox: FlowMemberInboxService;
  resolveTarget: (channelId: string, from: string, to: FlowPeerTarget) => Promise<FlowMember>;
  wake: (channelId: string, agentId: string) => void;
  now?: () => string;
}

export class FlowRelayService {
  private readonly now: () => string;

  constructor(private readonly deps: FlowRelayDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  async chains(channelId: string): Promise<FlowRelayChain[]> {
    return (await this.deps.repo.read<FlowRelayChain[]>(channelId, FLOW_RELAY_CHAINS_KEY)) ?? [];
  }

  





  async claim(input: {
    channelId: string;
    agentId: string;
    messageId: string;
    batch: readonly FlowMemberInboxItem[];
    relay: FlowRelayInput | undefined;
  }): Promise<FlowRelayStamp | null> {
    const { channelId, agentId, messageId } = input;
    const relay = input.relay ?? {};
    const replayed = (await this.chains(channelId)).find((c) => c.lastMessageId === messageId);
    if (replayed) return stampOf(replayed);
    const next = relay.to ? await this.deps.resolveTarget(channelId, agentId, relay.to) : undefined;
    const at = this.now();
    let stamp: FlowRelayStamp | null = null;
    let refusal: string | undefined;
    await this.deps.repo.mutate<FlowRelayChain[]>(channelId, FLOW_RELAY_CHAINS_KEY, (current) => {
      const chains = current ?? [];
      stamp = null;
      refusal = undefined;
      const live = liveRelay(chains, Date.parse(at));
      const holding = Boolean(live && live.holder === agentId && input.batch.some((e) => e.kind === "relay" && e.correlationId === live.chainId));
      const step = relayStep({
        live, holding,
        ...(next ? { to: next.agentId } : {}),
        ...(relay.rounds !== undefined ? { rounds: relay.rounds } : {}),
        ...(relay.stop ? { stop: true } : {}),
      });
      if (step.kind === "none") return undefined;
      if (step.kind === "refuse") {
        refusal = step.reason;
        return undefined;
      }
      const base: FlowRelayChain = step.kind === "pass" && step.start
        ? { chainId: `relay_${createHash("sha256").update(`${channelId}|${messageId}`).digest("hex").slice(0, 12)}`, rounds: step.rounds, round: 0, holder: agentId, state: "open", startedBy: agentId, lastMessageId: messageId, updatedAt: at }
        : live!;
      const moved: FlowRelayChain = step.kind === "pass"
        ? { ...base, round: step.round, holder: next!.agentId, lastMessageId: messageId, updatedAt: at }
        : { ...base, round: step.round, state: step.state, lastMessageId: messageId, updatedAt: at };
      stamp = stampOf(moved);
      const rest = chains.filter((c) => c.chainId !== moved.chainId);
      return [...rest, moved].slice(-CHAINS_KEPT);
    });
    if (refusal) throw new FlowVoiceError(refusal, "VALIDATION");
    return stamp;
  }

  
  async pass(channelId: string, from: string, stamp: FlowRelayStamp, text: string): Promise<void> {
    if (!stamp.next) return;
    const members = await this.deps.repo.ledger.listMembers(channelId);
    const name = members.find((m) => m.agentId === from)?.name ?? from;
    await this.deps.inbox.enqueue(channelId, stamp.next, [{
      kind: "relay",
      messageId: `relay_${stamp.chainId}_${stamp.round}`,
      text: `${name}（第 ${stamp.round}/${stamp.rounds} 棒）：${text}`,
      at: this.now(),
      correlationId: stamp.chainId,
      relay: { round: stamp.round + 1, rounds: stamp.rounds },
    }]);
    this.deps.wake(channelId, stamp.next);
  }
}

function stampOf(chain: FlowRelayChain): FlowRelayStamp {
  return { chainId: chain.chainId, round: chain.round, rounds: chain.rounds, ...(chain.state === "open" ? { next: chain.holder } : {}) };
}
