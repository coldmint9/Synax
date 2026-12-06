import { useCallback, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { getConversationController, type ConversationState, type ConversationController } from "./conversationController";

const identity = (state: ConversationState) => state;

const retainSnapshot = () => null;

export function useConversationState<T = ConversationState>(sessionId: string, selector: (state: ConversationState) => T = identity as (state: ConversationState) => T): T {
  const controller = getConversationController(sessionId);
  
  
  
  const subscribe = useCallback(() => controller.retain(), [controller]);
  useSyncExternalStore(subscribe, retainSnapshot, retainSnapshot);
  return useStore(controller.store, selector);
}

const noopSubscribe = () => () => {};

export function useScopedConversationValue<T>(controller: ConversationController | undefined, selector: (state: ConversationState) => T): T | undefined {
  return useSyncExternalStore(controller?.subscribe ?? noopSubscribe,
    () => controller ? selector(controller.getSnapshot()) : undefined);
}
