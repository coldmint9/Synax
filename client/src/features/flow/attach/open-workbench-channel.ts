import type { NavigateFunction } from "react-router-dom";
import { preserveWorkbenchView } from "../../agent-workspace/workbenchMainView";
import { isHiddenFlowChannel, useFlowStore } from "../data/flow-store";
import { requestFlowOpen } from "./flow-open-target";


export function flowChannelPath(
  channelId?: string | null,
  currentSearch?: string,
): string {
  const href = !channelId
    ? "/flow"
    : `/flow?channel=${encodeURIComponent(channelId)}`;
  return currentSearch ? preserveWorkbenchView(href, currentSearch) : href;
}





export function openWorkbenchFlowChannel(
  navigate: NavigateFunction,
  channelId: string,
  currentSearch?: string,
): void {
  if (isHiddenFlowChannel(channelId)) return;
  requestFlowOpen({ channelId });
  navigate(flowChannelPath(channelId, currentSearch));
}
