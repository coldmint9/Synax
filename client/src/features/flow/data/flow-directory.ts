









import { flowApi } from "../../../adapters/transport/flow";
import type { FlowChannel, FlowMember, FlowMemberConfig, FlowPatchMemberRequest } from "../../../../../packages/contracts/flow";
import { useFlowStore } from "./flow-store";
import { flowSummaryFromChannel } from "./flow-types";

let reading: Promise<boolean> | null = null;







export function refreshFlowDirectory(afterChange = false): Promise<boolean> {
  
  if (reading) return afterChange ? reading.then(() => refreshFlowDirectory()) : reading;
  reading = flowApi
    .directory()
    .then((members) => {
      useFlowStore.getState().setDirectory(members);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      reading = null;
    });
  return reading;
}


function mirror(member: FlowMember): void {
  const store = useFlowStore.getState();
  for (const [channelId, state] of Object.entries(store.channels)) {
    if (!state.members.some((m) => m.agentId === member.agentId)) continue;
    store.updateChannel(channelId, (s) => ({
      ...s,
      members: s.members.map((m) => (m.agentId === member.agentId ? { ...member, joinedSeq: m.joinedSeq } : m)),
      people: { ...s.people, [member.agentId]: member },
    }));
  }
}

function joined(channelId: string, member: FlowMember): void {
  useFlowStore.getState().updateChannel(channelId, (state) => ({
    ...state,
    members: [...state.members.filter((m) => m.agentId !== member.agentId), member],
    people: { ...state.people, [member.agentId]: member },
  }));
}

function listed(channel: FlowChannel): void {
  const store = useFlowStore.getState();
  store.upsertSummary({ ...(store.summaries[channel.id] ?? flowSummaryFromChannel(channel)), name: channel.name });
}


function renameDirect(member: FlowMember): void {
  const store = useFlowStore.getState();
  const entry = store.directory?.find((e) => e.member.agentId === member.agentId);
  const summary = entry?.directChannelId ? store.summaries[entry.directChannelId] : undefined;
  if (summary && summary.name !== member.name) store.upsertSummary({ ...summary, name: member.name });
}








export async function createFlowMember(
  config: FlowMemberConfig,
  projectId: string | null,
  joinChannelId?: string,
): Promise<{ member: FlowMember; directChannelId: string }> {
  const { member, channel } = await flowApi.createMember({ config, ...(projectId ? { projectId } : {}) });
  listed(channel);
  if (joinChannelId) joined(joinChannelId, await flowApi.joinMember(joinChannelId, member.agentId));
  await refreshFlowDirectory(true);
  return { member, directChannelId: channel.id };
}


export async function saveFlowMember(agentId: string, changes: FlowPatchMemberRequest): Promise<FlowMember> {
  const member = await flowApi.patchMember(agentId, changes);
  mirror(member);
  renameDirect(member);
  await refreshFlowDirectory(true);
  return member;
}


export async function joinFlowMember(channelId: string, agentId: string): Promise<FlowMember> {
  const member = await flowApi.joinMember(channelId, agentId);
  joined(channelId, member);
  await refreshFlowDirectory(true);
  return member;
}


export async function leaveFlowChannel(channelId: string, agentId: string): Promise<void> {
  await flowApi.removeMember(channelId, agentId);
  useFlowStore.getState().updateChannel(channelId, (state) => ({
    ...state,
    members: state.members.filter((m) => m.agentId !== agentId),
  }));
  await refreshFlowDirectory(true);
}


export async function deleteFlowMember(agentId: string): Promise<void> {
  const before = useFlowStore.getState().directory?.find((e) => e.member.agentId === agentId);
  await flowApi.deleteMember(agentId);
  const store = useFlowStore.getState();
  for (const ref of before?.channels ?? []) {
    if (ref.kind === "direct") store.removeChannel(ref.channelId);
    else store.updateChannel(ref.channelId, (state) => ({ ...state, members: state.members.filter((m) => m.agentId !== agentId) }));
  }
  await refreshFlowDirectory(true);
}


export async function openFlowDirect(agentId: string, projectId: string | null): Promise<string> {
  const channel = await flowApi.openDirect(agentId, projectId ?? undefined);
  listed(channel);
  void refreshFlowDirectory(true);
  return channel.id;
}
