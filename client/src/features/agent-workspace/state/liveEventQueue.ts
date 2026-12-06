import type { SessionLiveEvent } from "../../../adapters/transport/sessionLive";


export interface LiveEventInput {
  event: SessionLiveEvent;
  




  streamSessionId?: string;
}







export const LIVE_EVENT_BATCH_MS = 16;

const MAX_QUEUED_EVENTS = 300;

let queue: LiveEventInput[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let dispatch: ((items: LiveEventInput[]) => void) | null = null;


export function setLiveEventDispatcher(
  next: ((items: LiveEventInput[]) => void) | null,
): void {
  dispatch = next;
}

export function enqueueLiveEvent(
  event: SessionLiveEvent,
  streamSessionId?: string,
): void {
  if (queue.length > 0 && queue[queue.length - 1].event === event) return;
  queue.push({ event, streamSessionId });
  if (queue.length >= MAX_QUEUED_EVENTS) {
    flushLiveEvents();
    return;
  }
  
  if (timer === null) timer = setTimeout(flushLiveEvents, LIVE_EVENT_BATCH_MS);
}


export function flushLiveEvents(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (queue.length === 0) return;
  const items = queue;
  queue = [];
  try {
    dispatch?.(items);
  } catch (error) {
    console.error("Live event batch failed", error);
  }
}


export function discardQueuedLiveEvents(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  queue = [];
}


export function queuedLiveEventCount(): number {
  return queue.length;
}
