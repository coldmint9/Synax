import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  createFrameCoalescer,
  listen,
  observeResize,
  type FrameCoalescer,
} from "../../shared/core/dom";


export const CHANGED_FILES_VISIBLE_ROWS = 8;

interface ViewportState {
  scrollable: boolean;
  atBottom: boolean;
}

const INITIAL_STATE: ViewportState = { scrollable: false, atBottom: true };






export function ChangedFilesViewport({
  ariaLabel,
  children,
}: {
  ariaLabel: string;
  children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const [rowHeight, setRowHeight] = useState(0);
  const [state, setState] = useState<ViewportState>(INITIAL_STATE);

  const sync = useCallback(() => {
    const node = viewport.current;
    if (!node) return;
    const first = rows.current?.firstElementChild;
    const measured = first ? first.getBoundingClientRect().height : 0;
    if (measured > 0) {
      setRowHeight((current) =>
        Math.abs(current - measured) < 0.5 ? current : measured,
      );
    }
    const scrollable = node.scrollHeight - node.clientHeight > 1;
    const atBottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
    setState((current) =>
      current.scrollable === scrollable && current.atBottom === atBottom
        ? current
        : { scrollable, atBottom },
    );
  }, []);

  
  
  const frameRef = useRef<FrameCoalescer | null>(null);
  if (frameRef.current === null) frameRef.current = createFrameCoalescer(sync);
  const scheduleSync = useCallback(() => {
    frameRef.current?.schedule();
  }, []);

  const attachViewport = useCallback(
    (node: HTMLDivElement | null) => {
      viewport.current = node;
      if (!node) return undefined;
      scheduleSync();
      const stopResize = observeResize(node, scheduleSync);
      const stopScroll = listen(node, "scroll", scheduleSync, { passive: true });
      return () => {
        stopResize?.();
        stopScroll?.();
        frameRef.current?.cancel();
      };
    },
    [scheduleSync],
  );

  const attachRows = useCallback(
    (node: HTMLDivElement | null) => {
      rows.current = node;
      if (!node) return undefined;
      scheduleSync();
      return observeResize(node, scheduleSync);
    },
    [scheduleSync],
  );

  
  const maxHeight =
    rowHeight > 0 ? rowHeight * CHANGED_FILES_VISIBLE_ROWS : undefined;

  return (
    <div className="ws-changes-viewport">
      <div
        className="ws-changes-scroll"
        ref={attachViewport}
        role="group"
        aria-label={ariaLabel}
        tabIndex={0}
        style={maxHeight === undefined ? undefined : { maxHeight }}
      >
        <div className="ws-changes-rows" ref={attachRows}>
          {children}
        </div>
      </div>
      <div
        className="ws-changes-fade"
        data-visible={state.scrollable && !state.atBottom ? "true" : "false"}
        aria-hidden="true"
      />
    </div>
  );
}
