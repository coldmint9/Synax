





















interface MotionState {
  
  pinned: boolean;
  scheduled: boolean;
  tail: boolean;
  delta: number;
  target: number | null;
  




  hold: number;
  
  holdSettle: number;
  
  holdFrame: number;
  
  writes: { instant: number };
}


const HOLD_LIMIT = 160;








const HOLD_SETTLE_FRAMES = 2;

const states = new WeakMap<HTMLElement, MotionState>();















type MeasuredTail = (root: HTMLElement) => number | null | undefined;
const measuredTails = new WeakMap<HTMLElement, MeasuredTail>();

export function registerMeasuredTail(
  root: HTMLElement | null | undefined,
  tail: MeasuredTail,
): void {
  if (root) measuredTails.set(root, tail);
}

export function releaseMeasuredTail(
  root: HTMLElement | null | undefined,
): void {
  if (root) measuredTails.delete(root);
}


export function measuredTailTarget(
  root: HTMLElement | null | undefined,
): number | null | undefined {
  return root ? measuredTails.get(root)?.(root) : undefined;
}


function tailHoldSpacer(root: HTMLElement): HTMLElement | null {
  return root.querySelector<HTMLElement>("[data-transcript-tail-hold]");
}

function cancelHoldSettle(state: MotionState): void {
  if (state.holdFrame) cancelAnimationFrame(state.holdFrame);
  state.holdFrame = 0;
  state.holdSettle = 0;
}

function resetTailHold(root: HTMLElement): void {
  const state = states.get(root);
  if (state) {
    state.hold = 0;
    cancelHoldSettle(state);
  }
  const spacer = tailHoldSpacer(root);
  if (spacer && spacer.style.height !== "0px") spacer.style.height = "0px";
}








function armHoldSettle(root: HTMLElement, state: MotionState): void {
  state.holdSettle = HOLD_SETTLE_FRAMES;
  if (state.holdFrame) return;
  const step = () => {
    state.holdFrame = 0;
    if (states.get(root) !== state) return;
    state.holdSettle -= 1;
    if (state.holdSettle > 0) {
      state.holdFrame = requestAnimationFrame(step);
      return;
    }
    resetTailHold(root);
  };
  state.holdFrame = requestAnimationFrame(step);
}





export function releaseTailHold(root: HTMLElement | null | undefined): void {
  if (root) resetTailHold(root);
}

function stateFor(root: HTMLElement): MotionState {
  let state = states.get(root);
  if (!state) {
    state = {
      pinned: true,
      scheduled: false,
      tail: false,
      delta: 0,
      target: null,
      hold: 0,
      holdSettle: 0,
      holdFrame: 0,
      writes: { instant: 0 },
    };
    states.set(root, state);
  }
  return state;
}












function writeTail(root: HTMLElement, state: MotionState): void {
  const measured = measuredTailTarget(root);
  
  
  if (measured === null) return;
  const spacer = tailHoldSpacer(root);
  const spacerHeight = spacer?.offsetHeight ?? 0;
  
  
  const target =
    measured ?? root.scrollHeight - spacerHeight - root.clientHeight;
  
  
  
  const hold = Math.max(state.hold, target);
  state.hold = hold;
  if (spacer) {
    const reserve = Math.min(HOLD_LIMIT, Math.max(0, hold - target));
    const height = `${reserve}px`;
    if (spacer.style.height !== height) spacer.style.height = height;
    
    
    if (reserve > 0) armHoldSettle(root, state);
    else cancelHoldSettle(state);
  }
  if (hold - root.scrollTop <= 0) return;
  root.scrollTop = hold;
  state.writes.instant += 1;
}

function flush(root: HTMLElement): void {
  const state = stateFor(root);
  state.scheduled = false;
  const tail = state.tail;
  const delta = state.delta;
  const target = state.target;
  state.tail = false;
  state.delta = 0;
  state.target = null;

  
  if (tail && state.pinned) {
    writeTail(root, state);
    return;
  }
  if (target !== null) {
    root.scrollTop = target;
    state.writes.instant += 1;
    return;
  }
  if (delta !== 0) {
    root.scrollTop += delta;
    state.writes.instant += 1;
  }
  
}

function schedule(root: HTMLElement): void {
  const state = stateFor(root);
  if (state.scheduled) return;
  state.scheduled = true;
  
  queueMicrotask(() => {
    if (states.get(root) === state) flush(root);
  });
}


export function requestTailFollow(root: HTMLElement | null | undefined): void {
  if (!root) return;
  stateFor(root).tail = true;
  schedule(root);
}


export function requestScrollDelta(
  root: HTMLElement | null | undefined,
  delta: number,
): void {
  if (!root || delta === 0) return;
  const state = stateFor(root);
  state.delta += delta;
  schedule(root);
}


export function requestScrollTop(
  root: HTMLElement | null | undefined,
  top: number,
): void {
  if (!root) return;
  const state = stateFor(root);
  
  state.delta = 0;
  state.target = Math.max(0, top);
  schedule(root);
}

export function isTailPinned(root: HTMLElement | null | undefined): boolean {
  return root ? stateFor(root).pinned : true;
}

export function setTailPinned(
  root: HTMLElement | null | undefined,
  pinned: boolean,
): void {
  if (!root) return;
  stateFor(root).pinned = pinned;
  
  if (!pinned) resetTailHold(root);
}


export function flushTranscriptMotion(root: HTMLElement | null | undefined): void {
  if (!root) return;
  flush(root);
}


export function releaseTranscriptMotion(root: HTMLElement | null | undefined): void {
  if (!root) return;
  const state = states.get(root);
  if (state) cancelHoldSettle(state);
  states.delete(root);
  measuredTails.delete(root);
}


export function transcriptMotionWrites(
  root: HTMLElement | null | undefined,
): { instant: number } {
  return root ? { ...stateFor(root).writes } : { instant: 0 };
}
