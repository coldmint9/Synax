import type { FlowChannel, FlowMember } from "../../../../packages/contracts/flow.js";
import type { FlowLedger } from "./flow-ports.js";


export interface Holding {
  channel: FlowChannel;
  member: FlowMember;
}


export function canonicalDirectoryMember(holdings: readonly Holding[]): FlowMember {
  return (holdings.find((h) => h.channel.kind === "direct") ?? holdings[0]!).member;
}

export async function directoryHoldings(ledger: Pick<FlowLedger, "listChannels" | "listMembers">): Promise<Map<string, Holding[]>> {
  const channels = (await ledger.listChannels()).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const rosters = await Promise.all(channels.map(async (channel) => ({ channel, members: await ledger.listMembers(channel.id) })));
  const out = new Map<string, Holding[]>();
  for (const { channel, members } of rosters)
    for (const member of members) {
      const list = out.get(member.agentId);
      if (list) list.push({ channel, member });
      else out.set(member.agentId, [{ channel, member }]);
    }
  return out;
}
