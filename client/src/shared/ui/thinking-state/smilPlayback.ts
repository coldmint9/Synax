










import { RUNTIME_MOTION_ATTRIBUTE, RUNTIME_MOTION_PAUSED } from "../../lib/motionPacing";

export interface SmilPlaybackEntry {
  svg: SVGSVGElement;
  live: boolean;
  visible: boolean;
}

const entries = new Map<SVGSVGElement, SmilPlaybackEntry>();

let intersection: IntersectionObserver | null = null;
let attributeWatch: MutationObserver | null = null;
let reducedMotionQuery: MediaQueryList | null = null;
let listening = false;

function canControl(
  svg: SVGSVGElement,
): svg is SVGSVGElement & { pauseAnimations: () => void; unpauseAnimations: () => void } {
  return typeof svg.pauseAnimations === "function" && typeof svg.unpauseAnimations === "function";
}


export function shouldPlaySmil(entry: Pick<SmilPlaybackEntry, "live" | "visible">, signals: {
  hidden: boolean;
  reducedMotion: boolean;
  pagePaused: boolean;
}): boolean {
  if (!entry.visible || signals.hidden || signals.reducedMotion) return false;
  return entry.live || !signals.pagePaused;
}


function isOnScreen(el: Element, win: Window = window): boolean | null {
  if (!el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return rect.bottom > 0 && rect.right > 0 && rect.top < win.innerHeight && rect.left < win.innerWidth;
}





function reviveSmil(entry: SmilPlaybackEntry): void {
  const svg = entry.svg;
  if (!svg.parentElement) return;
  const next = svg.cloneNode(true) as SVGSVGElement;
  intersection?.unobserve(svg);
  entries.delete(svg);
  svg.replaceWith(next);
  entry.svg = next;
  entries.set(next, entry);
  intersection?.observe(next);
  if (canControl(next)) next.unpauseAnimations();
}

export function syncSmilPlayback(
  entry: SmilPlaybackEntry,
  doc: Document = document,
  win: Window = window,
  options: { revive?: boolean } = {},
): void {
  if (!canControl(entry.svg)) return;
  const play = shouldPlaySmil(entry, {
    hidden: doc.hidden,
    reducedMotion: Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches),
    pagePaused: doc.documentElement.getAttribute(RUNTIME_MOTION_ATTRIBUTE) === RUNTIME_MOTION_PAUSED,
  });
  if (play) {
    entry.svg.unpauseAnimations();
    if (options.revive) reviveSmil(entry);
  } else {
    entry.svg.pauseAnimations();
  }
}

function syncAll(): void {
  for (const entry of [...entries.values()]) syncSmilPlayback(entry);
}

function resumeForeground(doc: Document = document, win: Window = window): void {
  for (const entry of [...entries.values()]) {
    const visible = isOnScreen(entry.svg, win);
    if (visible != null) entry.visible = visible;
    syncSmilPlayback(entry, doc, win, { revive: true });
  }
}

function onVisibilityChange(): void {
  if (document.hidden) syncAll();
  else resumeForeground();
}

function onForeground(): void {
  resumeForeground();
}

function ensureListeners(): void {
  if (listening) return;
  if (typeof IntersectionObserver !== "undefined") {
    intersection = new IntersectionObserver((records) => {
      for (const record of records) {
        const entry = entries.get(record.target as SVGSVGElement);
        if (!entry) continue;
        entry.visible = record.isIntersecting;
        syncSmilPlayback(entry);
      }
    });
  }
  if (typeof MutationObserver !== "undefined" && document.documentElement) {
    attributeWatch = new MutationObserver(syncAll);
    attributeWatch.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [RUNTIME_MOTION_ATTRIBUTE],
    });
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", onForeground);
  window.addEventListener("pageshow", onForeground);
  reducedMotionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
  reducedMotionQuery?.addEventListener("change", syncAll);
  listening = true;
}

function releaseListeners(): void {
  if (entries.size > 0) return;
  intersection?.disconnect();
  intersection = null;
  attributeWatch?.disconnect();
  attributeWatch = null;
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("focus", onForeground);
  window.removeEventListener("pageshow", onForeground);
  reducedMotionQuery?.removeEventListener("change", syncAll);
  reducedMotionQuery = null;
  listening = false;
}

export function attachSmilPlayback(svg: SVGSVGElement, live: boolean): () => void {
  const entry: SmilPlaybackEntry = {
    svg,
    live,
    
    visible: true,
  };
  entries.set(svg, entry);
  ensureListeners();
  intersection?.observe(svg);
  syncSmilPlayback(entry);
  return () => {
    intersection?.unobserve(entry.svg);
    entries.delete(entry.svg);
    releaseListeners();
  };
}

export function __resetSmilPlaybackForTests(): void {
  for (const entry of [...entries.values()]) intersection?.unobserve(entry.svg);
  entries.clear();
  releaseListeners();
}
