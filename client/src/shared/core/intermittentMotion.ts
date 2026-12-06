import { observeIntersection } from "./dom";


const waiting = new Set<() => void>();
let wake: ReturnType<typeof setTimeout> | undefined;

function scheduleGesture() {
  if (wake !== undefined || !waiting.size) return;
  wake = setTimeout(() => {
    wake = undefined;
    const next = waiting.values().next().value;
    if (!next) return;
    waiting.delete(next);
    waiting.add(next);
    next();
    scheduleGesture();
  }, 3500 + Math.random() * 2400);
}

function remove(play: () => void) {
  waiting.delete(play);
  if (!waiting.size) {
    clearTimeout(wake);
    wake = undefined;
  }
}

export function bindIntermittentMotion(host: Element, play: () => void, cancel: () => void) {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  let visible = false;
  let first = true;
  const update = () => {
    const active = visible && !document.hidden && document.hasFocus() && !reduce.matches;
    host.toggleAttribute("data-motion-visible", active);
    if (!active) {
      remove(play);
      cancel();
    } else if (!waiting.has(play)) {
      waiting.add(play);
      if (first && waiting.size === 1) play();
      first = false;
      scheduleGesture();
    }
  };
  const stop = observeIntersection(host, entries => {
    visible = entries.at(-1)?.isIntersecting === true;
    update();
  });
  const events = new AbortController();
  const options = { signal: events.signal };
  window.addEventListener("focus", update, options);
  window.addEventListener("blur", update, options);
  document.addEventListener("visibilitychange", update, options);
  reduce.addEventListener("change", update, options);
  return () => {
    stop?.();
    events.abort();
    remove(play);
    cancel();
    host.removeAttribute("data-motion-visible");
  };
}
