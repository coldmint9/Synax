import { useLocation } from "react-router-dom";
import {
  directoryMemberForDirect,
  directoryMembersInChannel,
  type FlowFaceMember,
} from "../../features/flow/data/flowMemberLookup";
import { useFlowStore } from "../../features/flow/data/flow-store";
import {
  isFlowWorkbenchPath,
  type WorkbenchMainView,
} from "../../features/agent-workspace/workbenchMainView";

export function useWorkbenchMainFaces(view: WorkbenchMainView): {
  members: FlowFaceMember[];
  interactive: boolean;
} {
  const location = useLocation();
  const directory = useFlowStore((state) => state.directory);
  const summaries = useFlowStore((state) => state.summaries);
  const channels = useFlowStore((state) => state.channels);
  const channelId = new URLSearchParams(location.search).get("channel");

  if (view === "board" || !isFlowWorkbenchPath(location.pathname) || !channelId) {
    return { members: [], interactive: false };
  }

  const summary = summaries[channelId];
  const loaded = channels[channelId]?.members ?? [];
  const fromDirectory = directoryMembersInChannel(directory, channelId);
  const members = loaded.length > 0 ? loaded : fromDirectory;
  const direct = directoryMemberForDirect(directory, channelId);
  if (summary?.kind === "direct" || direct) {
    const member = direct ?? members[0];
    return { members: member ? [member] : [], interactive: true };
  }
  return { members, interactive: false };
}
