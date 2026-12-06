import {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { listen, observeResize } from "../../shared/core/dom";
import { subscribeFrame } from "../../shared/core/frameTicker";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { setSessionHistoryReading } from "./state/sessionTailWindow";
import { scrollTranscriptToEnd } from "./TimelineVirtualWindow";
import {
  measuredTailTarget,
  releaseTailHold,
  requestTailFollow,
  setTailPinned,
} from "./transcriptMotion";

const positions = new Map<
  string,
  { top: number; pinned: boolean; reading: boolean; firstId?: string }
>();

const RESTORE_MAX_FRAMES = 24;

const RESTORE_STABLE_FRAMES = 2;


const noSnapshot = () => null;
const noop = () => {};

export interface TranscriptScrollController {
  





  scrollToBottom: (force?: boolean) => void;
  
  isRestoring: boolean;
}


export function useTranscriptScroll(
  scrollRef: RefObject<HTMLDivElement | null>,
  sessionId?: string,
  onReadingHistoryChange?: (reading: boolean) => void,
  ready = true,
): TranscriptScrollController {
  const pinnedRef = useRef(true);
  const readingRef = useRef(false);
  const lastTopRef = useRef(0);
  const readingChangeRef = useRef(onReadingHistoryChange);
  readingChangeRef.current = onReadingHistoryChange;

  const restoringRef = useRef(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const lastSessionIdRef = useRef<string | undefined>(undefined);

  







  const writeTail = useCallback((element: HTMLDivElement) => {
    requestTailFollow(element);
  }, []);

  const scrollToBottom = useCallback(
    (force = true) => {
      const element = scrollRef.current;
      if (!element) return;
      if (force) {
        
        
        const wasAway = !pinnedRef.current || readingRef.current;
        pinnedRef.current = true;
        setTailPinned(element, true);
        if (readingRef.current) {
          readingRef.current = false;
          readingChangeRef.current?.(false);
        }
        if (wasAway) {
          releaseTailHold(element);
          if (scrollTranscriptToEnd(element)) return;
        }
      } else if (!pinnedRef.current) {
        return;
      }
      
      
      writeTail(element);
    },
    [scrollRef, writeTail],
  );

  








  const subscribeVisit = useCallback(
    (_listener: () => void) => {
      const element = scrollRef.current;
      if (!element || !sessionId || !ready) return noop;

      const firstVisit = lastSessionIdRef.current === undefined;
      const switched =
        !firstVisit && lastSessionIdRef.current !== sessionId;
      lastSessionIdRef.current = sessionId;
      
      
      if (firstVisit || switched) releaseTailHold(element);
      restoringRef.current = true;
      if (switched) setIsRestoring(true);

      const content = element.firstElementChild;
      const previous = positions.get(sessionId);
      let firstId =
        useAgentSessionStore.getState().sessionDetailCache[sessionId]?.messages[0]?.id;
      const saved = previous?.firstId === firstId ? previous : undefined;
      pinnedRef.current = saved?.pinned ?? true;
      readingRef.current = saved?.reading ?? false;
      setTailPinned(element, pinnedRef.current);
      
      
      
      const unsubscribe = useAgentSessionStore.subscribe((state) => {
        if (state.selectedSessionId === sessionId)
          firstId = state.sessionDetailCache[sessionId]?.messages[0]?.id;
      });

      
      
      
      const restoreTop = pinnedRef.current ? undefined : (saved?.top ?? 0);

      let disposed = false;
      let restored = false;
      let manualUntil = 0;
      let pointerDown = false;
      let lastHeight = -1;
      let lastClientHeight = -1;
      let restoreFrames = 0;
      let stableFrames = 0;
      let restoreHeight = 0;
      let restoreClientHeight = 0;
      let stopFrames: (() => void) | undefined;
      
      
      lastTopRef.current = saved?.top ?? 0;

      const endRestore = () => {
        restoringRef.current = false;
        if (switched) setIsRestoring(false);
        stopFrames?.();
        stopFrames = undefined;
      };

      const publish = (reading: boolean) => {
        if (readingRef.current === reading) return;
        readingRef.current = reading;
        readingChangeRef.current?.(reading);
      };
      const markManual = () => {
        manualUntil = performance.now() + 1000;
        endRestore();
      };
      const handlePointerDown = () => {
        pointerDown = true;
        markManual();
      };
      const handlePointerUp = () => {
        pointerDown = false;
      };
      const handleKeyDown = (event: Event) => {
        const { key } = event as KeyboardEvent;
        if (
          [
            "ArrowUp",
            "ArrowDown",
            "PageUp",
            "PageDown",
            "Home",
            "End",
            " ",
          ].includes(key)
        )
          markManual();
      };
      const inspectDisclosure = (event: Event) => {
        if (!(event.target instanceof Element)) return;
        const disclosure = event.target.closest("summary, [aria-expanded]");
        if (!disclosure) return;
        
        
        if (disclosure.closest("[data-activity-toggle]")) return;
        
        endRestore();
        pinnedRef.current = false;
        setTailPinned(element, false);
        publish(true);
      };
      const readHistory = () => {
        endRestore();
        pinnedRef.current = false;
        setTailPinned(element, false);
        publish(true);
      };
      const handleDisclosureKey = (event: Event) => {
        const { key } = event as KeyboardEvent;
        if (key === "Enter" || key === " ") inspectDisclosure(event);
      };
      const handleScroll = () => {
        
        
        const top = element.scrollTop;
        const height = element.scrollHeight;
        const clientHeight = element.clientHeight;
        const distance = height - top - clientHeight;
        const manual = pointerDown || performance.now() <= manualUntil;
        const movedUp = top < lastTopRef.current - 1;
        const resized = height !== lastHeight || clientHeight !== lastClientHeight;
        
        
        if (distance <= 48 || manual || (movedUp && !resized)) {
          pinnedRef.current = distance <= 48;
          setTailPinned(element, pinnedRef.current);
        }
        if (distance <= 32) publish(false);
        else if (distance >= 96 && movedUp && manual) publish(true);
        lastTopRef.current = top;
        lastHeight = element.scrollHeight;
        lastClientHeight = element.clientHeight;
      };

      const stops = [
        listen(element, "click", inspectDisclosure, { capture: true }),
        listen(element, "transcript-history-reading", readHistory),
        listen(element, "keydown", handleDisclosureKey, { capture: true }),
        listen(element, "scroll", handleScroll, { passive: true }),
        listen(element, "wheel", markManual, { passive: true }),
        listen(element, "touchmove", markManual, { passive: true }),
        listen(element, "pointerdown", handlePointerDown),
        listen(element, "keydown", handleKeyDown),
        listen(window, "pointerup", handlePointerUp),
        listen(window, "pointercancel", handlePointerUp),
      ];

      
      
      
      const settleRestore = () => {
        if (disposed || !restoringRef.current) return;
        const height = element.scrollHeight;
        const clientHeight = element.clientHeight;
        stableFrames =
          height === restoreHeight &&
          clientHeight === restoreClientHeight &&
          !element.querySelector("[data-entry-pending='true']")
            ? stableFrames + 1
            : 0;
        restoreHeight = height;
        restoreClientHeight = clientHeight;
        if (pinnedRef.current) writeTail(element);
        if (
          stableFrames >= RESTORE_STABLE_FRAMES ||
          ++restoreFrames >= RESTORE_MAX_FRAMES
        )
          endRestore();
      };

      
      
      
      const restoreVisit = () => {
        if (disposed) return;
        
        
        element.scrollTop =
          restoreTop ?? measuredTailTarget(element) ?? element.scrollHeight;
        lastTopRef.current = element.scrollTop;
        lastHeight = element.scrollHeight;
        lastClientHeight = element.clientHeight;
        restoreHeight = lastHeight;
        restoreClientHeight = lastClientHeight;
        readingChangeRef.current?.(readingRef.current);
        if (!restoringRef.current) return;
        settleRestore();
      };

      stopFrames = subscribeFrame(() => {
        if (disposed || !restoringRef.current) {
          stopFrames?.();
          stopFrames = undefined;
          return;
        }
        if (!restored) {
          restored = true;
          restoreVisit();
          return;
        }
        settleRestore();
      });

      
      
      const handleResize = () => {
        if (disposed) return;
        if (pinnedRef.current) writeTail(element);
        lastHeight = element.scrollHeight;
        lastClientHeight = element.clientHeight;
      };
      const stopContentResize = observeResize(content, handleResize);
      const stopElementResize = observeResize(element, handleResize);

      return () => {
        disposed = true;
        stopFrames?.();
        stopFrames = undefined;
        restoringRef.current = false;
        if (switched) setIsRestoring(false);
        unsubscribe();
        positions.delete(sessionId);
        positions.set(sessionId, {
          top: lastTopRef.current,
          pinned: pinnedRef.current,
          reading: readingRef.current,
          firstId,
        });
        setSessionHistoryReading(sessionId, false);
        if (positions.size > 32) positions.delete(positions.keys().next().value!);
        for (const stop of stops) stop?.();
        stopContentResize?.();
        stopElementResize?.();
        readingChangeRef.current?.(false);
      };
    },
    [scrollRef, sessionId, ready, writeTail],
  );

  useSyncExternalStore(subscribeVisit, noSnapshot, noSnapshot);

  return { scrollToBottom, isRestoring };
}
