import {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { listen, observeResize } from "../../core/dom";


export const ZOOM_LEVELS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6];
export const MIN_ZOOM = ZOOM_LEVELS[0];
export const MAX_ZOOM = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];






const WHEEL_ZOOM_SENSITIVITY = 0.002;

const MAX_WHEEL_FACTOR = 2;


export const DEFAULT_STAGE_PADDING = 32;

export interface MediaSize {
  width: number;
  height: number;
}


export function fitBoxSize(
  natural: MediaSize | undefined,
  viewport: MediaSize | undefined,
  zoom: number,
): MediaSize | undefined {
  if (!natural || !viewport) return undefined;
  if (natural.width <= 0 || natural.height <= 0) return undefined;
  const fit = Math.min(
    viewport.width / natural.width,
    viewport.height / natural.height,
    1,
  );
  return scaleSize(natural, fit * zoom);
}


export function fitWidthSize(
  natural: MediaSize | undefined,
  maxWidth: number | undefined,
  zoom: number,
): MediaSize | undefined {
  if (!natural || !maxWidth || maxWidth <= 0) return undefined;
  if (natural.width <= 0 || natural.height <= 0) return undefined;
  const fit = Math.min(maxWidth / natural.width, 1);
  return scaleSize(natural, fit * zoom);
}

function scaleSize(natural: MediaSize, scale: number): MediaSize {
  const width = Math.max(1, natural.width * scale);
  return { width, height: width * (natural.height / natural.width) };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}


function zoomAfterWheel(zoom: number, deltaY: number): number {
  if (deltaY === 0) return zoom;
  const factor = clamp(
    Math.exp(-deltaY * WHEEL_ZOOM_SENSITIVITY),
    1 / MAX_WHEEL_FACTOR,
    MAX_WHEEL_FACTOR,
  );
  
  return Math.round(clamp(zoom * factor, MIN_ZOOM, MAX_ZOOM) * 10_000) / 10_000;
}


function wheelDeltaY(event: WheelEvent, stage: HTMLElement): number {
  if (event.deltaMode === 1) return event.deltaY * 16;
  if (event.deltaMode === 2) return event.deltaY * stage.clientHeight;
  return event.deltaY;
}


interface ZoomAnchor {
  
  x: number;
  y: number;
  clientX: number;
  clientY: number;
}





function measureZoomAnchor(
  stage: HTMLElement,
  clientX: number,
  clientY: number,
): ZoomAnchor | null {
  const content = stage.firstElementChild;
  if (!content) return null;
  const rect = content.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: clamp((clientX - rect.left) / rect.width, 0, 1),
    y: clamp((clientY - rect.top) / rect.height, 0, 1),
    clientX,
    clientY,
  };
}






function applyZoomAnchor(stage: HTMLElement, anchor: ZoomAnchor): void {
  const content = stage.firstElementChild;
  if (!content) return;
  const rect = content.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  stage.scrollLeft += rect.left - (anchor.clientX - anchor.x * rect.width);
  stage.scrollTop += rect.top - (anchor.clientY - anchor.y * rect.height);
}

export interface ZoomPanStageProps {
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
}

export interface ZoomPanOptions {
  




  wheelZoom?: boolean;
}








export function useZoomPan({ wheelZoom = false }: ZoomPanOptions = {}) {
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [stageElement, setStageElement] = useState<HTMLDivElement | null>(null);
  
  const zoomRef = useRef(zoom);
  
  const anchorRef = useRef<ZoomAnchor | null>(null);
  const [drag, setDrag] = useState<{
    pointerId: number;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);

  const zoomIn = useCallback(
    () => setZoom((current) => ZOOM_LEVELS.find((level) => level > current + 0.001) ?? MAX_ZOOM),
    [],
  );
  const zoomOut = useCallback(
    () =>
      setZoom(
        (current) =>
          [...ZOOM_LEVELS].reverse().find((level) => level < current - 0.001) ?? MIN_ZOOM,
      ),
    [],
  );
  const resetZoom = useCallback(() => setZoom(1), []);
  const toggleZoom = useCallback(
    () => setZoom((current) => (current === 1 ? 2 : 1)),
    [],
  );

  
  
  
  
  
  const stageRef = useCallback(
    (stage: HTMLDivElement | null) => {
      setStageElement(stage);
      if (!stage) return undefined;
      zoomRef.current = zoom;
      const anchor = anchorRef.current;
      if (anchor) {
        anchorRef.current = null;
        applyZoomAnchor(stage, anchor);
      }
      measureStage(stage);
      const onWheel = (event: Event) => {
        if (!(event instanceof WheelEvent)) return;
        if (!wheelZoom && !event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        const next = zoomAfterWheel(zoomRef.current, wheelDeltaY(event, stage));
        if (next === zoomRef.current) return;
        anchorRef.current = measureZoomAnchor(stage, event.clientX, event.clientY);
        zoomRef.current = next;
        setZoom(next);
      };
      const stopWheel = listen(stage, "wheel", onWheel, { passive: false });
      return () => {
        stopWheel?.();
        
        setStageElement(null);
      };
    },
    [zoom, wheelZoom],
  );

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomIn();
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoomOut();
    } else if (event.key === "0") {
      event.preventDefault();
      resetZoom();
    }
  };

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || zoom <= 1) return;
    const stage = event.currentTarget;
    setDrag({
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: stage.scrollLeft,
      top: stage.scrollTop,
    });
    stage.setPointerCapture?.(event.pointerId);
    setDragging(true);
  };
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const stage = event.currentTarget;
    stage.scrollLeft = drag.left - (event.clientX - drag.x);
    stage.scrollTop = drag.top - (event.clientY - drag.y);
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDrag(null);
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const stageProps: ZoomPanStageProps = {
    onPointerDown: startDrag,
    onPointerMove: moveDrag,
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
    onDoubleClick: toggleZoom,
  };

  return {
    zoom,
    setZoom,
    zoomIn,
    zoomOut,
    resetZoom,
    toggleZoom,
    dragging,
    stageRef,
    stageElement,
    stageProps,
    onKeyDown,
  };
}

interface StageBox {
  width: number;
  height: number;
}

interface StageFitCache {
  boxWidth: number;
  boxHeight: number;
  fit: MediaSize;
}








const stageBoxes = new WeakMap<Element, StageBox>();
const stageFits = new WeakMap<Element, Map<number, StageFitCache>>();
const stageFitListeners = new Set<() => void>();

function measureStage(element: HTMLElement): void {
  const width = element.clientWidth;
  const height = element.clientHeight;
  const previous = stageBoxes.get(element);
  if (previous && previous.width === width && previous.height === height) return;
  stageBoxes.set(element, { width, height });
  for (const listener of [...stageFitListeners]) listener();
}

function readStageFit(
  element: HTMLElement,
  padding: number,
): MediaSize | undefined {
  const box = stageBoxes.get(element);
  if (!box) return undefined;
  
  
  let cache = stageFits.get(element);
  if (!cache) {
    cache = new Map();
    stageFits.set(element, cache);
  }
  const previous = cache.get(padding);
  const width = box.width - padding;
  const height = box.height - padding;
  
  if (width <= 0 || height <= 0) return previous?.fit;
  if (
    previous &&
    previous.boxWidth === box.width &&
    previous.boxHeight === box.height
  ) {
    return previous.fit;
  }
  const fit = { width, height };
  cache.set(padding, { boxWidth: box.width, boxHeight: box.height, fit });
  return fit;
}


export function useStageFit(
  element: HTMLElement | null,
  padding: number = DEFAULT_STAGE_PADDING,
): MediaSize | undefined {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!element) return () => {};
      stageFitListeners.add(listener);
      
      measureStage(element);
      const stopResize = observeResize(element, () => measureStage(element));
      return () => {
        stopResize?.();
        stageFitListeners.delete(listener);
      };
    },
    [element],
  );
  const getSnapshot = useCallback(
    () => (element ? readStageFit(element, padding) : undefined),
    [element, padding],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
