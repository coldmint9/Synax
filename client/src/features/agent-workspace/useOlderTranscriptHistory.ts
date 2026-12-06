import { setSessionHistoryReading } from "./state/sessionTailWindow";
import { anchorVirtualEntry, virtualEntryOffset } from "./TimelineVirtualWindow";
import {
  useCallback, useRef, useState, useSyncExternalStore, type RefObject,
} from "react";
import { useAgentSessionStore } from "./state/agentSessionStore";
import {
  createFrameCoalescer,
  listen,
  observeResize,
} from "../../shared/core/dom";
import { subscribeFrame } from "../../shared/core/frameTicker";

interface ScrollAnchor {
  sessionId: string;
  cursor: string;
  firstId?: string;
  epoch: number;
  top: number;
  height: number;
  entryId?: string;
  entryTop?: number;
}

const BUFFER_SCREENS = 2;

const SETTLE_MAX_FRAMES = 24;

const noSnapshot = () => null;









function watchPageSettlement(
  element: HTMLElement,
  headChanged: () => boolean,
  settled: () => void,
): () => void {
  const before = element.scrollHeight;
  let frames = 0;
  let stable = 0;
  let height = before;
  let unsubscribe: (() => void) | null = null;
  unsubscribe = subscribeFrame(() => {
    frames += 1;
    const next = element.scrollHeight;
    const pending = element.querySelector("[data-entry-pending='true']");
    stable = !pending && next === height ? stable + 1 : 0;
    height = next;
    const arrived = next !== before || headChanged();
    if ((arrived && stable >= 2) || frames >= SETTLE_MAX_FRAMES) {
      unsubscribe?.();
      unsubscribe = null;
      settled();
    }
  });
  return () => {
    unsubscribe?.();
    unsubscribe = null;
  };
}


export function useOlderTranscriptHistory(
  scrollRef: RefObject<HTMLDivElement | null>,
  sessionId: string | null,
  active: boolean,
) {
  const page = useAgentSessionStore((state) =>
    sessionId ? state.sessionDetailCache[sessionId]?.historyWindow : undefined,
  );
  const firstId = useAgentSessionStore((state) =>
    state.selectedSessionId === sessionId ? state.messages[0]?.id : undefined,
  );
  const [loading, setLoading] = useState(false);
  const [settling, setSettling] = useState(false);
  const [error, setError] = useState("");
  const [prepared, setPrepared] = useState<{ sessionId: string; epoch: number } | null>(null);
  const pending = useRef<ScrollAnchor | null>(null);
  const busy = useRef(false);
  const blockedCursor = useRef<string | null>(null);
  const generation = useRef(0);
  const stopSettlement = useRef<(() => void) | null>(null);

  
  
  const resetKey = `${sessionId ?? ""}\u0000${page?.epoch ?? -1}`;
  const lastResetKey = useRef(resetKey);
  if (lastResetKey.current !== resetKey) {
    lastResetKey.current = resetKey;
    generation.current += 1;
    busy.current = false;
    pending.current = null;
    blockedCursor.current = null;
    setLoading(false);
    setSettling(false);
    setError("");
    setPrepared(null);
  }

  
  
  const subscribeReset = useCallback(
    () => () => {
      generation.current += 1;
      pending.current = null;
      stopSettlement.current?.();
      stopSettlement.current = null;
    },
    [sessionId, page?.epoch],
  );
  useSyncExternalStore(subscribeReset, noSnapshot, noSnapshot);

  
  
  const subscribeAnchor = useCallback(() => {
    const anchor = pending.current;
    if (!anchor || anchor.sessionId !== sessionId) return () => {};
    if (anchor.epoch !== page?.epoch) {
      pending.current = null;
      return () => {};
    }
    if (anchor.firstId === firstId && anchor.cursor === page?.olderCursor)
      return () => {};
    const element = scrollRef.current;
    if (element) {
      const anchored = anchor.entryId && anchor.entryTop !== undefined &&
        anchorVirtualEntry(element, anchor.entryId, anchor.entryTop);
      if (!anchored) element.scrollTop = anchor.top + element.scrollHeight - anchor.height;
    }
    pending.current = null;
    return () => {};
  }, [firstId, page?.olderCursor, page?.epoch, scrollRef, sessionId]);
  useSyncExternalStore(subscribeAnchor, noSnapshot, noSnapshot);

  const loadOlder = useCallback(async (manual = false, prefill = false) => {
    const element = scrollRef.current;
    if (!active || !sessionId || !element || element.clientHeight === 0 || !page?.olderCursor || busy.current ||
        useAgentSessionStore.getState().selectedSessionId !== sessionId) return;
    if (!manual && blockedCursor.current === page.olderCursor) return;
    blockedCursor.current = null;
    if (!prefill) {
      setSessionHistoryReading(sessionId, true);
      element.dispatchEvent(new Event("transcript-history-reading"));
    }
    busy.current = true;
    const token = ++generation.current;
    const cursor = page.olderCursor;
    pending.current = {
      sessionId, cursor, firstId, epoch: page.epoch,
      top: element.scrollTop, height: element.scrollHeight,
    };
    const rootTop = element.getBoundingClientRect().top;
    const visible = Array.from(element.querySelectorAll<HTMLElement>("[data-session-entry]"))
      .find(row => row.getBoundingClientRect().bottom > rootTop);
    if (visible?.dataset.sessionEntry) {
      const offset = virtualEntryOffset(element, visible.dataset.sessionEntry);
      if (offset !== undefined) {
        pending.current.entryId = visible.dataset.sessionEntry;
        pending.current.entryTop = offset - element.scrollTop;
      }
    }
    setLoading(true);
    setError("");
    try {
      await useAgentSessionStore.getState().loadOlderHistory(prefill ? { retainViewport: true } : undefined);
    } catch (cause) {
      if (generation.current === token) {
        pending.current = null;
        blockedCursor.current = cursor;
        setError(String(cause));
      }
    } finally {
      if (generation.current === token) {
        const state = useAgentSessionStore.getState();
        
        if (state.sessionDetailCache[sessionId]?.historyWindow?.olderCursor === cursor)
          blockedCursor.current = cursor;
        if (pending.current?.sessionId === sessionId &&
            pending.current.firstId === state.messages[0]?.id &&
            pending.current.cursor === state.sessionDetailCache[sessionId]?.historyWindow?.olderCursor)
          pending.current = null;
        busy.current = false;
        setLoading(false);
        
        if (element.isConnected && state.messages[0]?.id !== firstId) {
          setSettling(true);
          stopSettlement.current?.();
          stopSettlement.current = watchPageSettlement(
            element,
            () => useAgentSessionStore.getState().messages[0]?.id !== firstId,
            () => {
              stopSettlement.current = null;
              if (generation.current === token) setSettling(false);
            },
          );
        } else {
          setSettling(false);
        }
      }
    }
  }, [active, firstId, page?.olderCursor, page?.epoch, scrollRef, sessionId]);

  
  
  
  const subscribeMeasure = useCallback(() => {
    const element = scrollRef.current;
    if (!active || !element || !sessionId || !page || loading) return () => {};
    const measuredPage = page;
    const check = createFrameCoalescer(() => {
      if (!element.clientHeight || busy.current) return;
      const needsBuffer =
        element.scrollHeight - element.clientHeight <
        element.clientHeight * BUFFER_SCREENS;
      if (
        needsBuffer &&
        measuredPage.olderCursor &&
        blockedCursor.current !== measuredPage.olderCursor
      ) {
        void loadOlder(false, true);
      } else {
        setPrepared((previous) =>
          previous?.sessionId === sessionId &&
          previous.epoch === measuredPage.epoch
            ? previous
            : { sessionId, epoch: measuredPage.epoch },
        );
      }
    });
    const stopResize = observeResize(element, check.schedule);
    const firstChild = element.firstElementChild;
    const stopFirst = firstChild
      ? observeResize(firstChild, check.schedule)
      : undefined;
    check.schedule();
    return () => {
      check.cancel();
      stopResize?.();
      stopFirst?.();
    };
  }, [active, loading, loadOlder, page, scrollRef, sessionId]);
  useSyncExternalStore(subscribeMeasure, noSnapshot, noSnapshot);

  
  
  const subscribeGestures = useCallback(() => {
    const element = scrollRef.current;
    if (!active || !element || !sessionId || !page?.olderCursor)
      return () => {};
    let upwardIntent = false;
    let lastTop = element.scrollTop;
    let touchY = 0;
    let dragging = false;
    const check = createFrameCoalescer(() => {
      if (!upwardIntent || element.clientHeight === 0) return;
      upwardIntent = false;
      if (element.scrollTop <= Math.max(96, element.clientHeight * BUFFER_SCREENS))
        void loadOlder();
    });
    const onScroll = () => {
      if (pending.current) {
        if (pending.current.entryTop !== undefined)
          pending.current.entryTop -= element.scrollTop - pending.current.top;
        pending.current.top = element.scrollTop;
        pending.current.height = element.scrollHeight;
      }
      if (dragging && element.scrollTop < lastTop) upwardIntent = true;
      lastTop = element.scrollTop;
      if (upwardIntent) check.schedule();
    };
    const onWheel = (event: Event) => {
      upwardIntent = (event as WheelEvent).deltaY < 0;
      if (upwardIntent) check.schedule();
    };
    const onKey = (event: Event) => {
      if (["ArrowUp", "PageUp", "Home"].includes((event as KeyboardEvent).key)) {
        upwardIntent = true;
        check.schedule();
      }
    };
    const onTouchStart = (event: Event) => {
      touchY = (event as TouchEvent).touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (event: Event) => {
      const y = (event as TouchEvent).touches[0]?.clientY ?? touchY;
      upwardIntent = y > touchY;
      touchY = y;
      if (upwardIntent) check.schedule();
    };
    const onPointerDown = () => { dragging = true; };
    const onPointerUp = () => { dragging = false; };
    const stops = [
      listen(element, "scroll", onScroll, { passive: true }),
      listen(element, "wheel", onWheel, { passive: true }),
      listen(element, "keydown", onKey),
      listen(element, "touchstart", onTouchStart, { passive: true }),
      listen(element, "touchmove", onTouchMove, { passive: true }),
      listen(element, "pointerdown", onPointerDown),
      listen(window, "pointerup", onPointerUp),
      listen(window, "pointercancel", onPointerUp),
    ];
    return () => {
      check.cancel();
      for (const stop of stops) stop?.();
    };
  }, [active, loadOlder, page?.olderCursor, scrollRef, sessionId]);
  useSyncExternalStore(subscribeGestures, noSnapshot, noSnapshot);

  return {
    loading, settling, error, hasEarlier: Boolean(page?.olderCursor),
    retry: () => loadOlder(true),
    ready: !page?.olderCursor || (prepared?.sessionId === sessionId && prepared.epoch === page?.epoch),
  };
}
