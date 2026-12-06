import type { FlowDirectoryEntry, FlowMember } from "../../../../../packages/contracts/flow";

export type FlowFaceMember = Pick<FlowMember, "agentId" | "name" | "hue" | "role">;


export function directoryMembersInChannel(
  directory: readonly FlowDirectoryEntry[] | null | undefined,
  channelId: string,
): FlowFaceMember[] {
  const members: FlowFaceMember[] = [];
  for (const entry of directory ?? []) {
    const inChannel =
      entry.directChannelId === channelId ||
      entry.channels.some((channel) => channel.channelId === channelId);
    if (inChannel) members.push(entry.member);
  }
  return members;
}

export function directoryMemberForDirect(
  directory: readonly FlowDirectoryEntry[] | null | undefined,
  channelId: string,
): FlowFaceMember | undefined {
  return directory?.find((entry) => entry.directChannelId === channelId)?.member;
}
