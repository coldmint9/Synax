import {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { listen } from "../../shared/core/dom";
import { subscribeFrame } from "../../shared/core/frameTicker";
import { TRANSCRIPT_ENTRY_READY_EVENT } from "./TimelineLazyEntry";


const PENDING_SELECTOR = "[data-entry-pending='true']";

const RECONCILE_FRAMES = 2;


const noSnapshot = () => null;
const noop = () => {};

function pendingEntryIds(element: HTMLElement): Set<string> {
  const ids = new Set<string>();
  element.querySelectorAll<HTMLElement>(PENDING_SELECTOR).forEach((node) => {
    const entryId = node.dataset.sessionEntry;
    if (entryId) ids.add(entryId);
  });
  return ids;
}















export function useTranscriptRenderPending(
  root: RefObject<HTMLElement | null>,
  switchKey: string | null,
  enabled = true,
): boolean {
  const previousKey = useRef(switchKey);
  const [pending, setPending] = useState(false);

  const subscribePending = useCallback(() => {
    const switched = previousKey.current !== switchKey;
    previousKey.current = switchKey;
    const element = root.current;
    if (!enabled || !switched || !switchKey || !element) return noop;

    const waiting = pendingEntryIds(element);
    if (waiting.size === 0) {
      setPending(false);
      return noop;
    }
    setPending(true);

    const stopReady = listen(element, TRANSCRIPT_ENTRY_READY_EVENT, (event) => {
      const entryId =
        event.target instanceof HTMLElement
          ? event.target.dataset.sessionEntry
          : undefined;
      if (!entryId || !waiting.delete(entryId)) return;
      if (waiting.size === 0) setPending(false);
    });

    
    
    
    const reconcile = () => {
      waiting.forEach((entryId) => {
        const node = element.querySelector<HTMLElement>(
          `[data-session-entry="${entryId}"]`,
        );
        if (!node || !node.hasAttribute("data-entry-pending"))
          waiting.delete(entryId);
      });
      pendingEntryIds(element).forEach((entryId) => waiting.add(entryId));
      if (waiting.size === 0) setPending(false);
    };
    let frames = 0;
    let stopFrames: (() => void) | undefined;
    stopFrames = subscribeFrame(() => {
      frames += 1;
      if (frames < RECONCILE_FRAMES) return;
      stopFrames?.();
      stopFrames = undefined;
      reconcile();
    });

    return () => {
      stopReady?.();
      stopFrames?.();
    };
  }, [root, switchKey, enabled]);

  useSyncExternalStore(subscribePending, noSnapshot, noSnapshot);

  return enabled ? pending : false;
}
