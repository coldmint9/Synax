







export interface PollerOptions {
  
  immediate?: boolean;
  





  onResume?: () => void;
}

interface Poller {
  users: number;
  intervalMs: number;
  tick: () => void;
  onResume?: () => void;
  timer: ReturnType<typeof setInterval> | null;
}

const pollers = new Map<string, Poller>();
let hidden = false;
let visibilityBound = false;

function startTimer(poller: Poller) {
  if (poller.timer || hidden) return;
  poller.timer = setInterval(poller.tick, poller.intervalMs);
}

function stopTimer(poller: Poller) {
  if (!poller.timer) return;
  clearInterval(poller.timer);
  poller.timer = null;
}

function onVisibilityChange() {
  const wasHidden = hidden;
  hidden = typeof document !== "undefined" && document.hidden;
  for (const poller of pollers.values()) {
    if (hidden) {
      stopTimer(poller);
      continue;
    }
    
    
    const paused = poller.timer === null;
    startTimer(poller);
    if (wasHidden && paused) poller.onResume?.();
  }
}

function bindVisibility() {
  if (visibilityBound || typeof document === "undefined") return;
  document.addEventListener("visibilitychange", onVisibilityChange);
  hidden = document.hidden;
  visibilityBound = true;
}

function unbindVisibility() {
  if (!visibilityBound || typeof document === "undefined") return;
  document.removeEventListener("visibilitychange", onVisibilityChange);
  visibilityBound = false;
  hidden = false;
}

export function acquirePoller(
  key: string,
  intervalMs: number,
  tick: () => void,
  options: PollerOptions = {},
): () => void {
  let poller = pollers.get(key);
  if (!poller) {
    poller = { users: 0, intervalMs, tick, onResume: options.onResume, timer: null };
    pollers.set(key, poller);
  }
  poller.users += 1;
  if (poller.users === 1) {
    bindVisibility();
    startTimer(poller);
    if (options.immediate) poller.tick();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    poller!.users -= 1;
    if (poller!.users > 0) return;
    stopTimer(poller!);
    pollers.delete(key);
    if (pollers.size === 0) unbindVisibility();
  };
}

export function pollerCount(): number {
  return pollers.size;
}


export function resetPollers(): void {
  for (const poller of pollers.values()) stopTimer(poller);
  pollers.clear();
  unbindVisibility();
}
