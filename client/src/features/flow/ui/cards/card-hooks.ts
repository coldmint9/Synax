import { useState } from "react";
import { useLocale } from "../../../../shared/hooks/useLocale";
import { useFlowStore } from "../../data/flow-store";
import type { FlowCard, FlowCardActionKind, FlowCardAnswers } from "../../data/flow-types";
import { useFlowActions } from "../flow-actions";

export type CardOf<K extends FlowCard["kind"]> = Extract<FlowCard, { kind: K }>;

export interface FlowCardProps<K extends FlowCard["kind"]> {
  card: CardOf<K>;
}


export function useCardThread(threadId: string | undefined) {
  const actions = useFlowActions();
  return useFlowStore((s) => (threadId ? s.channels[actions.channelId]?.threads[threadId] : undefined));
}

export function useMemberOf(agentId: string | undefined) {
  const actions = useFlowActions();
  return useFlowStore((s) => (agentId ? s.channels[actions.channelId]?.people[agentId] : undefined));
}






export function useCardAction(card: FlowCard) {
  const actions = useFlowActions();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: FlowCardActionKind, option?: number, answers?: FlowCardAnswers) => {
    if (busy) return;
    setBusy(option === undefined ? action : `${action}:${option}`);
    setError(null);
    try {
      
      await (answers ? actions.cardAction(card, action, option, answers) : actions.cardAction(card, action, option));
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : "The action was rejected.");
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

export function useT() {
  return useLocale().t;
}
