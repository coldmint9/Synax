import { createContext, useContext } from "react";
import type { FlowCard, FlowCardActionKind, FlowCardAnswers, FlowThreadControl } from "../data/flow-types";


export interface FlowActions {
  channelId: string;
  cardAction: (card: FlowCard, action: FlowCardActionKind, option?: number, answers?: FlowCardAnswers) => Promise<void>;
  control: (threadId: string, control: FlowThreadControl) => Promise<void>;
  openPeer?: (agentId: string) => void;
  openThread: (threadId: string, resultRunId?: string) => void;
  replyTo: (threadId: string) => void;
}

export const FlowActionsContext = createContext<FlowActions | null>(null);

export function useFlowActions(): FlowActions {
  const value = useContext(FlowActionsContext);
  if (!value) throw new Error("FlowActionsContext missing");
  return value;
}
