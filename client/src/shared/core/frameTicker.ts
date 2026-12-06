
















export type FrameStep = (now: number, deltaMs: number) => void;






const MAX_FRAME_DELTA_MS = 40;

interface Entry {
  step: FrameStep;
  
  minIntervalMs: number;
  lastRunAt: number;
}

const steps = new Map<FrameStep, Entry>();

let frameHandle = 0;

let lastFrameAt = 0;

let runningFrame = false;

let watchingVisibility = false;

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

function start(): void {
  if (runningFrame || frameHandle !== 0 || isDocumentHidden()) return;
  
  
  lastFrameAt = performance.now();
  frameHandle = requestAnimationFrame(tick);
}

function stop(): void {
  if (frameHandle === 0) return;
  cancelAnimationFrame(frameHandle);
  frameHandle = 0;
}

function tick(now: number): void {
  frameHandle = 0;
  runningFrame = true;
  try {
    const deltaMs = Math.min(MAX_FRAME_DELTA_MS, Math.max(0, now - lastFrameAt));
    lastFrameAt = now;
    
    
    for (const [step, entry] of [...steps]) {
      
      if (!steps.has(step)) continue;
      
      
      const sinceLastRun = now - entry.lastRunAt;
      
      
      if (entry.minIntervalMs > 0 && sinceLastRun >= 0 && sinceLastRun < entry.minIntervalMs) continue;
      entry.lastRunAt = now;
      try {
        step(now, deltaMs);
      } catch (error) {
        
        console.error("[frameTicker] frame step failed", error);
      }
    }
  } finally {
    runningFrame = false;
  }
  if (steps.size > 0 && !isDocumentHidden()) {
    frameHandle = requestAnimationFrame(tick);
  }
}

function onVisibilityChange(): void {
  if (isDocumentHidden()) stop();
  else start();
}

export interface FrameOptions {
  



  maxFps?: number;
}

export function subscribeFrame(step: FrameStep, options: FrameOptions = {}): () => void {
  const maxFps = options.maxFps ?? 60;
  steps.set(step, {
    step,
    minIntervalMs: maxFps > 0 ? (1000 / maxFps) * 0.9 : 0,
    lastRunAt: 0,
  });
  if (!watchingVisibility && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
    watchingVisibility = true;
  }
  start();
  return () => {
    if (!steps.delete(step) || steps.size > 0) return;
    stop();
    if (watchingVisibility && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    watchingVisibility = false;
  };
}

export function frameTickerListenerCount(): number {
  return steps.size;
}


export function frameTickerResetForTests(): void {
  steps.clear();
  stop();
  if (watchingVisibility && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }
  watchingVisibility = false;
  runningFrame = false;
}
