import { useSyncExternalStore } from 'react';










export interface FlowOpenTarget {
  
  channelId: string;
}

const listeners = new Set<() => void>();

let pending: FlowOpenTarget | null = null;

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}


function getSnapshot(): FlowOpenTarget | null {
  return pending;
}


export function requestFlowOpen(target: FlowOpenTarget): void {
  pending = { channelId: target.channelId };
  emit();
}


export function consumeFlowOpen(): FlowOpenTarget | null {
  if (!pending) return null;
  const target = pending;
  pending = null;
  emit();
  return target;
}

export function usePendingFlowOpen(): FlowOpenTarget | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
