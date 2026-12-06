import { useCallback, useRef, useState } from "react";
import type { DiffVirtualModel } from "./diffVirtualModel";
import { DIFF_VIEWPORT_FALLBACK } from "./diffVirtualModel";
import {
  createFrameCoalescer,
  listen,
  observeResize,
  type FrameCoalescer,
} from "../../shared/core/dom";

const OVERSCAN = 8;

export interface DiffVirtualRange {
  start: number;
  end: number;
  offset: number;
  totalHeight: number;
}











export function useDiffVirtualWindow(
  model: DiffVirtualModel,
  fallbackHeight: number = DIFF_VIEWPORT_FALLBACK,
) {
  const viewport = useRef<HTMLDivElement>(null);
  const modelRef = useRef(model);
  modelRef.current = model;
  const [range, setRange] = useState<DiffVirtualRange>(() => ({
    start: 0,
    end: Math.min(model.count, Math.ceil(fallbackHeight / 18) + OVERSCAN),
    offset: 0,
    totalHeight: model.totalHeight,
  }));
  const [stickyPath, setStickyPath] = useState<string | null>(null);

  const measure = useCallback(() => {
    const element = viewport.current;
    const current = modelRef.current;
    if (!element) return;
    const available = element.clientHeight || fallbackHeight;
    const maxTop = Math.max(0, current.totalHeight - available);
    const top = Math.max(0, Math.min(element.scrollTop, maxTop));
    if (element.scrollTop !== top) element.scrollTop = top;
    if (current.count <= 0) {
      setRange((previous) =>
        previous.start === 0 && previous.end === 0 && previous.totalHeight === 0
          ? previous
          : { start: 0, end: 0, offset: 0, totalHeight: 0 },
      );
      setStickyPath(null);
      return;
    }
    const first = current.indexOfOffset(top);
    const last = current.indexOfOffset(top + available);
    const start = Math.max(0, first - OVERSCAN);
    const end = Math.min(current.count, last + 1 + OVERSCAN);
    const offset = current.offsetOf(start);
    setRange((previous) =>
      previous.start === start &&
      previous.end === end &&
      previous.offset === offset &&
      previous.totalHeight === current.totalHeight
        ? previous
        : { start, end, offset, totalHeight: current.totalHeight },
    );
    if (!current.headers) {
      setStickyPath(null);
      return;
    }
    const row = current.rowAt(first);
    const headerStart = current.rowStartOfPath(row.path);
    const stuck =
      headerStart >= 0 && current.offsetOf(headerStart) < top - 0.5 ? row.path : null;
    setStickyPath((previous) => (previous === stuck ? previous : stuck));
  }, [fallbackHeight]);
  const measureRef = useRef(measure);
  measureRef.current = measure;

  const measureFrame = useRef<FrameCoalescer | null>(null);
  if (measureFrame.current === null) {
    measureFrame.current = createFrameCoalescer(() => measureRef.current());
  }

  const attachViewport = useCallback((node: HTMLDivElement | null) => {
    viewport.current = node;
    if (!node) {
      measureFrame.current?.cancel();
      return undefined;
    }
    const schedule = () => measureFrame.current?.schedule();
    const offScroll = listen(node, "scroll", schedule, { passive: true });
    const offResize = observeResize(node, schedule);
    measureRef.current();
    return () => {
      offScroll?.();
      offResize?.();
      measureFrame.current?.cancel();
      if (viewport.current === node) viewport.current = null;
    };
    
  }, [model]);

  const start = Math.max(0, Math.min(range.start, model.count));
  const end = Math.min(model.count, Math.max(start, range.end));
  const next: DiffVirtualRange = {
    start,
    end,
    offset: start < model.count ? model.offsetOf(start) : 0,
    totalHeight: model.totalHeight,
  };

  const scrollToIndex = useCallback((index: number) => {
    const element = viewport.current;
    const current = modelRef.current;
    if (!element || current.count <= 0) return;
    const target = Math.max(0, Math.min(current.count - 1, index));
    element.scrollTop = current.offsetOf(target);
    measure();
  }, [measure]);

  return { viewport, attachViewport, range: next, stickyPath, scrollToIndex };
}
