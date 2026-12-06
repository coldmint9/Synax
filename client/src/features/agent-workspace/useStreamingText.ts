import { useRef, useSyncExternalStore } from "react";
import { subscribeFrame } from "../../shared/core/frameTicker";


export const STREAM_REVEAL_MS = 160;

export const STREAM_REVEAL_MAX_FPS = 60;
const MIN_FRAME_MS = 1000 / STREAM_REVEAL_MAX_FPS;
const MAX_PENDING_GRAPHEMES = 512;

export const LINE_LAND_MS = 120;

export const LINE_LAND_BURST_MS = 48;

export const MAX_PENDING_LINES = 24;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });






export type RevealGranularity = "line" | "grapheme";

function documentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}


export type StreamingTextPaint = (host: HTMLElement, visible: string) => void;


export const paintStreamingText: StreamingTextPaint = (host, visible) => {
  const node = host.firstChild;
  if (node && node.nodeType === Node.TEXT_NODE) {
    if ((node as Text).data !== visible) (node as Text).data = visible;
  } else {
    host.textContent = visible;
  }
};










class RevealController {
  private visible: string;
  private target: string;
  private streaming: boolean;
  private initialized = false;
  private pending: number[] = [];
  private segmented = 0;
  private position = 0;
  private elapsed = 0;
  private speed = 0;
  private lineElapsed = 0;
  private lineInterval = 0;
  private readonly granularity: RevealGranularity;
  private releaseFrame: (() => void) | null = null;
  private notify: (() => void) | null = null;
  private paint: StreamingTextPaint | null = null;
  private host: HTMLElement | null = null;
  private painted: string | null = null;
  private paintDirty = true;
  private unbindFlush: (() => void) | null = null;
  
  private stopPending = false;
  
  private detached = false;

  constructor(
    text: string,
    streaming: boolean,
    animateInitial: boolean,
    granularity: RevealGranularity = "grapheme",
  ) {
    
    this.visible = streaming && animateInitial ? "" : text;
    this.target = text;
    this.streaming = streaming;
    this.granularity = granularity;
  }

  getVisible = (): string => this.visible;

  sync(text: string, streaming: boolean): void {
    if (this.initialized && text === this.target && streaming === this.streaming) return;
    const first = !this.initialized;
    this.initialized = true;
    this.target = text;
    this.streaming = streaming;
    this.paintDirty = true;
    if (!streaming || documentHidden() || prefersReducedMotion()) {
      this.flush();
      return;
    }
    
    if (!text.startsWith(this.visible)) {
      this.pending = [];
      this.segmented = 0;
      this.setVisible("");
    }
    if (this.granularity === "line") {
      this.syncLines(first);
      return;
    }
    if (!this.visible && text) {
      this.stopPending = true;
      this.pending = [];
      this.segmented = text.length;
      this.setVisible(text);
      return;
    }
    
    
    if (text.length > this.segmented) {
      const from = Math.max(this.segmented, this.visible.length);
      if (from < text.length) {
        for (const { index, segment } of segmenter.segment(text.slice(from)))
          this.pending.push(from + index + segment.length);
      }
      this.segmented = text.length;
    }
    
    
    const ends = this.pending;
    if (ends.length > MAX_PENDING_GRAPHEMES) {
      const cut = ends.length - MAX_PENDING_GRAPHEMES;
      this.setVisible(text.slice(0, ends[cut - 1]));
      this.pending = ends.slice(cut);
    }
    if (!this.pending.length) {
      this.stopPending = true;
      this.setVisible(text);
      return;
    }
    this.position = 0;
    this.speed = Math.max(0.08, this.pending.length / STREAM_REVEAL_MS);
  }

  




  private syncLines(first: boolean): void {
    const text = this.target;
    
    
    if (first) {
      this.segmented = text.length;
      const end = text.lastIndexOf("\n") + 1;
      if (end > 0) {
        this.stopPending = true;
        this.setVisible(text.slice(0, end));
      }
      return;
    }
    
    if (text.length > this.segmented) {
      const from = Math.max(this.segmented, this.visible.length);
      if (from < text.length) {
        let index = text.indexOf("\n", from);
        while (index !== -1) {
          this.pending.push(index + 1);
          index = text.indexOf("\n", index + 1);
        }
      }
      this.segmented = text.length;
    }
    
    
    const ends = this.pending;
    if (ends.length > MAX_PENDING_LINES) {
      const cut = ends.length - MAX_PENDING_LINES;
      this.setVisible(text.slice(0, ends[cut - 1]));
      this.pending = ends.slice(cut);
    }
    if (!this.pending.length) {
      this.stopPending = true;
      return;
    }
    
    
    this.lineElapsed = 0;
    this.lineInterval = 0;
  }

  
  subscribe = (onStoreChange: () => void): (() => void) => {
    this.detached = false;
    this.notify = onStoreChange;
    this.bindFlush();
    this.start();
    return () => {
      if (this.notify === onStoreChange) this.notify = null;
      this.scheduleDetachedStop();
    };
  };

  




  attach(host: HTMLElement, paint: StreamingTextPaint): () => void {
    this.detached = false;
    this.host = host;
    this.paint = paint;
    this.painted = null;
    this.paintNow();
    this.bindFlush();
    this.start();
    return () => {
      if (this.host === host) {
        this.host = null;
        this.paint = null;
        this.painted = null;
      }
      this.scheduleDetachedStop();
    };
  }

  




  private scheduleDetachedStop(): void {
    this.detached = true;
    queueMicrotask(() => {
      if (!this.detached) return;
      this.detached = false;
      if (this.notify || this.paint) return;
      this.unbindFlushListeners();
      this.stop();
    });
  }

  private setVisible(value: string): void {
    if (value === this.visible) return;
    this.visible = value;
    this.paintDirty = true;
  }

  private flush(): void {
    this.pending = [];
    this.segmented = this.target.length;
    this.position = 0;
    this.lineElapsed = 0;
    this.lineInterval = 0;
    this.stopPending = true;
    this.setVisible(this.target);
  }

  private paintNow(): void {
    if (!this.paintDirty && this.painted === this.visible) return;
    this.paintDirty = false;
    this.painted = this.visible;
    if (this.paint && this.host) this.paint(this.host, this.visible);
  }

  private emit(): void {
    this.paintNow();
    this.notify?.();
  }

  private start(): void {
    
    
    if (this.stopPending) {
      this.stopPending = false;
      this.stop();
    }
    this.ensureFrame();
  }

  





  private ensureFrame(): void {
    if (this.releaseFrame || !this.streaming || !this.pending.length) return;
    if (!this.notify && !this.paint) return;
    this.releaseFrame = subscribeFrame(this.step);
  }

  private stop(): void {
    this.elapsed = 0;
    if (!this.releaseFrame) return;
    this.releaseFrame();
    this.releaseFrame = null;
  }

  private flushFromEvent = (): void => {
    this.flush();
    this.stop();
    this.emit();
  };

  private bindFlush(): void {
    if (this.unbindFlush) return;
    if (!this.streaming || typeof window === "undefined" || typeof document === "undefined") return;
    const motion = window.matchMedia(REDUCED_MOTION_QUERY);
    const onMotion = () => {
      if (motion.matches) this.flushFromEvent();
    };
    const onVisibility = () => {
      if (document.hidden) this.flushFromEvent();
    };
    motion.addEventListener?.("change", onMotion);
    document.addEventListener("visibilitychange", onVisibility);
    this.unbindFlush = () => {
      motion.removeEventListener?.("change", onMotion);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }

  private unbindFlushListeners(): void {
    this.unbindFlush?.();
    this.unbindFlush = null;
  }

  private step = (_now: number, dt: number): void => {
    if (!this.pending.length || (!this.notify && !this.paint)) {
      this.stop();
      return;
    }
    if (this.granularity === "line") {
      this.stepLines(dt);
      return;
    }
    this.elapsed += dt;
    
    
    if (this.elapsed < MIN_FRAME_MS * 0.9) return;
    this.position += this.elapsed * this.speed;
    this.elapsed = 0;
    const ends = this.pending;
    const count = Math.min(ends.length, Math.floor(this.position));
    if (count <= 0) return;
    this.setVisible(this.target.slice(0, ends[count - 1]));
    this.pending = ends.slice(count);
    this.position -= count;
    this.emit();
    if (!this.pending.length) this.stop();
  };

  
  private stepLines(dt: number): void {
    this.lineElapsed += dt;
    if (this.lineElapsed < this.lineInterval) return;
    const end = this.pending[0];
    this.pending = this.pending.slice(1);
    this.setVisible(this.target.slice(0, end));
    this.lineElapsed = 0;
    this.lineInterval = this.pending.length > 6 ? LINE_LAND_BURST_MS : LINE_LAND_MS;
    this.emit();
    if (!this.pending.length) this.stop();
    else this.ensureFrame();
  }
}


export function useStreamingText(
  text: string,
  streaming: boolean,
  animateInitial = true,
  granularity: RevealGranularity = "line",
): string {
  const controllerRef = useRef<RevealController | null>(null);
  if (!controllerRef.current)
    controllerRef.current = new RevealController(text, streaming, animateInitial, granularity);
  const controller = controllerRef.current;
  
  
  controller.sync(text, streaming);
  
  
  
  const visible = useSyncExternalStore(
    (onStoreChange) => controller.subscribe(onStoreChange),
    controller.getVisible,
    controller.getVisible,
  );
  
  
  return !streaming ? text : text.startsWith(visible) ? visible : "";
}









export function useStreamingTextRef(
  text: string,
  streaming: boolean,
  animateInitial = true,
  paint: StreamingTextPaint = paintStreamingText,
  granularity: RevealGranularity = "grapheme",
): (node: HTMLElement | null) => (() => void) | undefined {
  const controllerRef = useRef<RevealController | null>(null);
  if (!controllerRef.current)
    controllerRef.current = new RevealController(text, streaming, animateInitial, granularity);
  const controller = controllerRef.current;
  
  
  controller.sync(text, streaming);
  const paintRef = useRef(paint);
  paintRef.current = paint;
  return (node: HTMLElement | null) => {
    if (!node) return undefined;
    return controller.attach(node, paintRef.current);
  };
}
