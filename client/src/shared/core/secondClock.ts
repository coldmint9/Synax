










import { acquirePoller } from "./scheduler";

const SECOND_MS = 1000;
const POLLER_KEY = "second-clock";

const listeners = new Set<() => void>();

let releasePoller: (() => void) | null = null;






let snapshot = Date.now();

export function secondSnapshot(): number {
  return snapshot;
}

function tick(): void {
  snapshot = Date.now();
  for (const listener of listeners) listener();
}

export function subscribeSecond(listener: () => void): () => void {
  
  
  if (listeners.size === 0) snapshot = Date.now();
  listeners.add(listener);
  
  
  if (listeners.size === 1) {
    releasePoller = acquirePoller(POLLER_KEY, SECOND_MS, tick, { onResume: tick });
  }
  return () => {
    if (!listeners.delete(listener)) return;
    if (listeners.size > 0) return;
    releasePoller?.();
    releasePoller = null;
  };
}
