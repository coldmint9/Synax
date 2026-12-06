







export type Cleanup = () => void;

export function observeResize(
  target: Element | null | undefined,
  callback: () => void,
): Cleanup | undefined {
  if (!target || typeof ResizeObserver === "undefined") return undefined;
  const observer = new ResizeObserver(callback);
  observer.observe(target);
  return () => observer.disconnect();
}

export function observeIntersection(
  target: Element | null | undefined,
  callback: IntersectionObserverCallback,
  options?: IntersectionObserverInit,
): Cleanup | undefined {
  if (!target || typeof IntersectionObserver === "undefined") return undefined;
  const observer = new IntersectionObserver(callback, options);
  observer.observe(target);
  return () => observer.disconnect();
}

export function listen<K extends keyof WindowEventMap>(
  target: Window | null | undefined,
  type: K,
  handler: (event: WindowEventMap[K]) => void,
  options?: AddEventListenerOptions,
): Cleanup | undefined;
export function listen<K extends keyof DocumentEventMap>(
  target: Document | null | undefined,
  type: K,
  handler: (event: DocumentEventMap[K]) => void,
  options?: AddEventListenerOptions,
): Cleanup | undefined;
export function listen(
  target: EventTarget | null | undefined,
  type: string,
  handler: EventListener,
  options?: AddEventListenerOptions,
): Cleanup | undefined;
export function listen(
  target: EventTarget | null | undefined,
  type: string,
  handler: EventListener,
  options?: AddEventListenerOptions,
): Cleanup | undefined {
  if (!target) return undefined;
  target.addEventListener(type, handler, options);
  return () => target.removeEventListener(type, handler, options);
}

export interface FrameCoalescer {
  
  schedule(): void;
  cancel(): void;
}

export function createFrameCoalescer(step: () => void): FrameCoalescer {
  let frame = 0;
  const run = () => {
    frame = 0;
    step();
  };
  return {
    schedule() {
      if (frame) return;
      if (typeof requestAnimationFrame === "function") {
        frame = requestAnimationFrame(run);
      } else {
        run();
      }
    },
    cancel() {
      if (!frame) return;
      cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
