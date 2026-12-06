
















export const RUNTIME_MOTION_ATTRIBUTE = "data-runtime-motion";
export const RUNTIME_MOTION_PAUSED = "paused";
export const MOTION_KEEP_ATTRIBUTE = "data-motion-keep";

export interface QuietSignals {
  hidden: boolean;
  reducedMotion: boolean;
  
  externalQuiet?: boolean;
}


export function shouldStayQuiet({ hidden, reducedMotion, externalQuiet }: QuietSignals): boolean {
  return hidden || reducedMotion || externalQuiet === true;
}

export interface MotionPacingOptions {
  doc?: Document;
  win?: Window;
}


let externalQuiet = false;

let settleInstalled: (() => void) | undefined;







export function setRuntimeConnectivityQuiet(quiet: boolean): void {
  if (externalQuiet === quiet) return;
  externalQuiet = quiet;
  settleInstalled?.();
}







export function installMotionPacing({ doc = document, win = window }: MotionPacingOptions = {}): () => void {
  const root = doc.documentElement;
  if (!root) return () => {};
  const motion = win.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;

  const apply = () =>
    setPaused(
      root,
      shouldStayQuiet({
        hidden: doc.hidden,
        reducedMotion: Boolean(motion?.matches),
        externalQuiet,
      }),
    );

  settleInstalled = apply;
  doc.addEventListener("visibilitychange", apply);
  motion?.addEventListener("change", apply);
  apply();

  return () => {
    if (settleInstalled === apply) settleInstalled = undefined;
    doc.removeEventListener("visibilitychange", apply);
    motion?.removeEventListener("change", apply);
    root.removeAttribute(RUNTIME_MOTION_ATTRIBUTE);
  };
}

function setPaused(root: HTMLElement, paused: boolean): void {
  if ((root.getAttribute(RUNTIME_MOTION_ATTRIBUTE) === RUNTIME_MOTION_PAUSED) === paused) return;
  if (paused) root.setAttribute(RUNTIME_MOTION_ATTRIBUTE, RUNTIME_MOTION_PAUSED);
  else root.removeAttribute(RUNTIME_MOTION_ATTRIBUTE);
}
