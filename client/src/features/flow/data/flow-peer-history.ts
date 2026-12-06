import { compareFlowPeers, flowPeerCursor, type FlowPeerPage, type FlowPeerReceipt } from "../../../../../packages/contracts/flow";
import { FLOW_WINDOW_MAX, type FlowChannelState } from "./flow-types";

export const peerRowKey = (row: FlowPeerReceipt) => `peer:${row.channelId}:${row.seq}`;



export function mergePeerReceipts(state: FlowChannelState, page: FlowPeerPage, mode: "initial" | "live" | "older"): FlowChannelState {
  const prior = mode === "initial" ? [] : state.peerReceipts;
  const rows = new Map(prior.map(row => [peerRowKey(row), row]));
  for (const row of page.rows) rows.set(peerRowKey(row), row);
  const sorted = [...rows.values()].sort(compareFlowPeers);
  const trimmed = sorted.length > FLOW_WINDOW_MAX;
  const peerReceipts = mode === "older" ? sorted.slice(0, FLOW_WINDOW_MAX) : sorted.slice(-FLOW_WINDOW_MAX);
  let peerCursor = mode === "live" ? state.peerCursor : page.next;
  if (trimmed && mode !== "older") peerCursor = flowPeerCursor(peerReceipts[0]);
  return {
    ...state, peerReceipts, peerCursor,
    tailTrimmed: state.tailTrimmed || (trimmed && mode === "older"),
  };
}
