import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefCallback,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  createFrameCoalescer,
  observeResize,
  type FrameCoalescer,
} from "../core/dom";

export interface VirtualRange {
  start: number;
  end: number;
  offset: number;
  height: number;
  totalHeight: number;
}
const OVERSCAN = 3;

const FOCUS_SETTLE_FRAMES = 12;






type ViewportRef = RefObject<HTMLDivElement | null> & RefCallback<HTMLDivElement>;


function prefixHeights(heights: readonly number[]): number[] {
  const offsets = new Array<number>(heights.length + 1);
  offsets[0] = 0;
  for (let index = 0; index < heights.length; index += 1) {
    offsets[index + 1] = offsets[index] + Math.max(heights[index] ?? 0, 1);
  }
  return offsets;
}


function rowIndexAt(offsets: readonly number[], offset: number): number {
  let low = 0;
  let high = offsets.length - 2;
  if (high < 0) return 0;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (offsets[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}












export function useVirtualWindow(
  count: number,
  rowHeight: number,
  maxHeight: number,
  rowHeights?: readonly number[],
) {
  const element = useRef<HTMLDivElement | null>(null);
  const mixed = Boolean(rowHeights && rowHeights.length === count);
  const offsets = useMemo(
    () => (mixed && rowHeights ? prefixHeights(rowHeights) : null),
    [mixed, rowHeights],
  );
  const totalHeight = offsets ? offsets[count] : count * rowHeight;
  const height = Math.min(totalHeight, maxHeight);
  const [range, setRange] = useState(() => ({
    start: 0,
    end: Math.min(count, Math.ceil(height / rowHeight) + OVERSCAN),
    
    
    count,
    rowHeight,
    offsets,
  }));
  const pendingFocus = useRef<number | null>(null);
  const config = useRef({ count, rowHeight, height, offsets, totalHeight });
  config.current = { count, rowHeight, height, offsets, totalHeight };

  const offsetOf = useCallback((index: number) => {
    const { offsets: current, rowHeight: uniform } = config.current;
    return current ? current[Math.min(index, current.length - 1)] : index * uniform;
  }, []);
  const rowHeightOf = useCallback((index: number) => {
    const { offsets: current, rowHeight: uniform } = config.current;
    if (!current) return uniform;
    return Math.max(current[Math.min(index + 1, current.length - 1)] - current[Math.min(index, current.length - 1)], 1);
  }, []);
  const indexOf = useCallback((scrollTop: number) => {
    const { offsets: current, rowHeight: uniform, count: rows } = config.current;
    if (!current) return Math.min(rows - 1, Math.floor(scrollTop / uniform));
    return Math.min(rows - 1, rowIndexAt(current, scrollTop));
  }, []);

  const measure = useCallback(() => {
    const viewport = element.current;
    if (!viewport) return;
    const { count, rowHeight, height, totalHeight, offsets } = config.current;
    const available = viewport.clientHeight || height;
    const top = Math.max(0, Math.min(viewport.scrollTop, totalHeight - available));
    if (viewport.scrollTop !== top) viewport.scrollTop = top;
    const start = Math.max(0, indexOf(top) - OVERSCAN);
    const lastVisible = indexOf(top + available);
    const end = Math.min(count, Math.max(start, lastVisible + 1 + OVERSCAN));
    
    const active = document.activeElement?.closest<HTMLElement>(
      "[data-virtual-index]",
    );
    if (pendingFocus.current === null && active && viewport.contains(active)) {
      const index = Number(active.dataset.virtualIndex);
      if (index < start || index >= end) viewport.focus({ preventScroll: true });
    }
    setRange((previous) =>
      previous.start === start &&
      previous.end === end &&
      previous.count === count &&
      previous.rowHeight === rowHeight &&
      previous.offsets === offsets
        ? previous
        : { start, end, count, rowHeight, offsets },
    );
  }, [indexOf]);

  
  
  const frame = useRef<FrameCoalescer | null>(null);
  if (frame.current === null) frame.current = createFrameCoalescer(measure);

  const focusElement = useCallback((index: number) => {
    const viewport = element.current;
    if (!viewport) return false;
    const target = viewport.querySelector<HTMLElement>(
      `[data-virtual-index="${index}"] button, [data-virtual-index="${index}"] a`,
    );
    if (!target) return false;
    target.focus({ preventScroll: true });
    pendingFocus.current = null;
    return true;
  }, []);

  const focusBudget = useRef(0);
  const applyPendingFocus = useCallback(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    if (focusElement(target)) return;
    if (focusBudget.current <= 0) return;
    focusBudget.current -= 1;
    focusFrame.current?.schedule();
  }, [focusElement]);
  const focusFrame = useRef<FrameCoalescer | null>(null);
  if (focusFrame.current === null)
    focusFrame.current = createFrameCoalescer(applyPendingFocus);

  
  
  const attachViewport = useCallback((node: HTMLDivElement | null) => {
    element.current = node;
    if (!node) return undefined;
    const schedule = () => frame.current?.schedule();
    
    
    node.addEventListener("scroll", schedule, { passive: true });
    const stopResize = observeResize(node, schedule);
    return () => {
      node.removeEventListener("scroll", schedule);
      stopResize?.();
      frame.current?.cancel();
      focusFrame.current?.cancel();
      if (element.current === node) element.current = null;
    };
  }, []);

  const viewport = useMemo(() => {
    const ref = ((node: HTMLDivElement | null) => {
      ref.current = node;
      const cleanup = attachViewport(node);
      if (!cleanup) return undefined;
      return () => {
        cleanup();
        ref.current = null;
      };
    }) as ViewportRef;
    ref.current = null;
    return ref;
  }, [attachViewport]);

  
  
  
  
  
  
  const attachContent = useCallback((node: HTMLDivElement | null) => {
    if (!node) return undefined;
    const schedule = () => frame.current?.schedule();
    const stopResize = observeResize(node, schedule);
    schedule();
    return stopResize;
  }, []);
  const content = useMemo<RefCallback<HTMLDivElement>>(
    () => (node) => attachContent(node),
    [attachContent, count, rowHeight, offsets],
  );

  const focusRow = (index: number) => {
    const viewportElement = element.current;
    if (!viewportElement || count === 0) return;
    const target = Math.max(0, Math.min(count - 1, index));
    pendingFocus.current = target;
    const available = viewportElement.clientHeight || height;
    const top = offsetOf(target);
    const targetHeight = rowHeightOf(target);
    if (top < viewportElement.scrollTop) viewportElement.scrollTop = top;
    else if (top + targetHeight > viewportElement.scrollTop + available)
      viewportElement.scrollTop = top + targetHeight - available;
    
    
    
    flushSync(measure);
    if (focusElement(target)) return;
    
    focusBudget.current = FOCUS_SETTLE_FRAMES;
    focusFrame.current?.schedule();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      (event.target instanceof HTMLElement &&
        event.target.matches("input, textarea, select"))
    )
      return;
    const active = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-virtual-index]",
    );
    const index = active
      ? Number(active.dataset.virtualIndex)
      : indexOf(element.current?.scrollTop ?? 0);
    const pageHeight = element.current?.clientHeight || height;
    const averageRow = Math.max(1, Math.round((config.current.totalHeight || rowHeight) / Math.max(count, 1)));
    const page = Math.max(1, Math.floor(pageHeight / averageRow));
    const next = {
      ArrowDown: index + (active ? 1 : 0),
      ArrowUp: index - 1,
      Home: 0,
      End: count - 1,
      PageDown: index + page,
      PageUp: index - page,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    focusRow(next);
  };
  const start = Math.min(range.start, Math.max(0, count - 1));
  const storedEnd = Math.min(count, Math.max(start, range.end));
  
  
  
  
  
  const end =
    range.count === count &&
    range.rowHeight === rowHeight &&
    range.offsets === offsets
      ? storedEnd
      : Math.min(
          count,
          Math.max(
            storedEnd,
            start + Math.ceil(height / rowHeight) + OVERSCAN,
          ),
        );
  return {
    viewport,
    content,
    onKeyDown,
    range: {
      start,
      end,
      offset: offsetOf(start),
      height,
      totalHeight,
    } satisfies VirtualRange,
  };
}
