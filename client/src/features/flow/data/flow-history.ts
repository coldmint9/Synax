





import { flowApi } from "../../../adapters/transport/flow";
import { emptyChannelState } from "./flow-reducers";
import { useFlowStore } from "./flow-store";

export interface FlowClearedHistory {
  
  headSeq: number;
  floorSeq: number;
}


export async function clearFlowHistory(channelId: string): Promise<FlowClearedHistory> {
  const cleared = await flowApi.clearChannelHistory(channelId);
  applyClearedHistory(channelId, cleared);
  return cleared;
}






export function applyClearedHistory(channelId: string, cleared: FlowClearedHistory): void {
  const store = useFlowStore.getState();
  const summary = store.summaries[channelId];
  if (summary) {
    
    const { lastAt: _lastAt, lastAuthor: _lastAuthor, ...rest } = summary;
    store.upsertSummary({ ...rest, lastPreview: "", unread: 0, headSeq: Math.max(summary.headSeq, cleared.headSeq) });
  }
  store.updateChannel(channelId, (state) => ({
    ...emptyChannelState(channelId),
    channel: state.channel
      ? { ...state.channel, headSeq: Math.max(state.channel.headSeq, cleared.headSeq) }
      : state.channel,
    members: state.members,
    people: state.people,
    cards: state.cards,
    threads: state.threads,
    
    lastSeq: Math.max(state.lastSeq, cleared.headSeq),
    hasMore: false,
    historyCursor: cleared.headSeq + 1,
    readSeq: Math.max(state.readSeq, cleared.headSeq),
  }));
}
