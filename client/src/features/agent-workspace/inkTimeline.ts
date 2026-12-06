













export const INK_PATCH_MS = 110;

export const INK_MIN_BLOOM_MS = 200;

export const INK_MAX_BLOOM_MS = 560;

export interface InkClock {
  
  text: string;
  
  delays: number[];
  
  anchor: number;
  
  gap: number;
  
  bloomMs: number;
}

export function createInkClock(): InkClock {
  return {
    text: "",
    delays: [],
    anchor: 0,
    gap: INK_MAX_BLOOM_MS / 2,
    bloomMs: INK_MAX_BLOOM_MS,
  };
}







export function advanceInkClock(clock: InkClock, text: string, now: number): InkClock {
  
  const current = text.startsWith(clock.text) ? clock : createInkClock();
  if (text.length <= current.text.length) return current;

  const delays = current.delays.slice(0, current.text.length);
  let anchor = current.anchor;
  let gap = current.gap;
  let opened = false;

  for (let index = current.text.length; index < text.length; index++) {
    if (!opened && now - anchor >= INK_PATCH_MS) {
      
      if (anchor > 0) gap = Math.min(800, Math.max(INK_PATCH_MS, now - anchor));
      anchor = now;
      opened = true;
    }
    delays.push(anchor - now);
  }

  return {
    text,
    delays,
    anchor,
    gap,
    bloomMs: Math.min(INK_MAX_BLOOM_MS, Math.max(INK_MIN_BLOOM_MS, gap * 2)),
  };
}


export function isInkSettled(delay: number | undefined, bloomMs: number): boolean {
  return delay === undefined || -delay > bloomMs + 120;
}
