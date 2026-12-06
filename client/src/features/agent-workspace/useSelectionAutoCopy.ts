import { useCallback, useRef, useSyncExternalStore, type RefObject } from "react";
import { copyTextToClipboard } from "../../adapters/electron/clipboard";
import { listen } from "../../shared/core/dom";
import { useNotificationStore } from "../../shared/state/notificationStore";


const SETTLE_MS = 260;

const MIN_CHARS = 2;

const DEDUPE_MS = 400;

const NOTIFY_THROTTLE_MS = 1600;

const NOTIFY_DURATION_MS = 2000;

const NOTIFICATION_ID = "selection-copy";

const EDITABLE_SELECTOR =
  'input, textarea, [contenteditable=""], [contenteditable="true"]';


const noSnapshot = () => null;

function elementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement;
}


function isTranscriptSelection(scope: Element, selection: Selection): boolean {
  for (const node of [selection.anchorNode, selection.focusNode]) {
    const element = elementOf(node);
    if (!element || !scope.contains(element)) return false;
    if (element.closest(EDITABLE_SELECTOR)) return false;
  }
  return true;
}








function subscribeSelectionCopy(
  scopeRef: RefObject<HTMLElement | null>,
  message: string,
  lastHit: { current: { text: string; at: number } },
  lastNotifiedAt: { current: number },
): () => void {
  let settleTimer: number | null = null;
  
  let pointerDown = false;
  
  let dragFromScope = false;

  const notify = () => {
    const now = Date.now();
    if (now - lastNotifiedAt.current < NOTIFY_THROTTLE_MS) return;
    lastNotifiedAt.current = now;
    useNotificationStore.getState().push({
      id: NOTIFICATION_ID,
      type: "success",
      message,
      duration: NOTIFY_DURATION_MS,
      
      resurface: true,
    });
  };

  const handleSelection = async () => {
    const scope = scopeRef.current;
    if (!scope) return;

    const selection = window.getSelection();
    const text = selection?.toString().trim() ?? "";
    if (!selection || !text) {
      lastHit.current = { text: "", at: 0 };
      return;
    }

    const now = Date.now();
    if (text === lastHit.current.text && now - lastHit.current.at < DEDUPE_MS)
      return;
    lastHit.current = { text, at: now };

    if (text.length < MIN_CHARS || selection.rangeCount === 0) return;
    if (!isTranscriptSelection(scope, selection)) return;

    const copied = await copyTextToClipboard(text);
    if (!copied) return;
    if ((window.getSelection()?.toString().trim() ?? "") !== text) return;
    notify();
  };

  const clearSettle = () => {
    if (settleTimer === null) return;
    window.clearTimeout(settleTimer);
    settleTimer = null;
  };

  const onSelectionChange = () => {
    
    if (pointerDown) return;
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      settleTimer = null;
      void handleSelection();
    }, SETTLE_MS);
  };

  const onPointerDown = (event: MouseEvent) => {
    const scope = scopeRef.current;
    const target = event.target;
    pointerDown = true;
    dragFromScope = Boolean(
      scope && target instanceof Node && scope.contains(target),
    );
    
    clearSettle();
  };

  const onPointerUp = () => {
    const finishedOnTranscript = pointerDown && dragFromScope;
    pointerDown = false;
    dragFromScope = false;
    if (finishedOnTranscript) void handleSelection();
  };

  const onWindowBlur = () => {
    pointerDown = false;
    dragFromScope = false;
    clearSettle();
  };

  const stopSelection = listen(document, "selectionchange", onSelectionChange);
  const stopPointerDown = listen(document, "mousedown", onPointerDown);
  const stopPointerUp = listen(document, "mouseup", onPointerUp);
  const stopBlur = listen(window, "blur", onWindowBlur);
  return () => {
    clearSettle();
    stopSelection?.();
    stopPointerDown?.();
    stopPointerUp?.();
    stopBlur?.();
  };
}













export function useSelectionAutoCopy({
  scopeRef,
  message,
}: {
  scopeRef: RefObject<HTMLElement | null>;
  message: string;
}): void {
  const lastHit = useRef({ text: "", at: 0 });
  const lastNotifiedAt = useRef(0);

  const subscribeToSelection = useCallback(
    () => subscribeSelectionCopy(scopeRef, message, lastHit, lastNotifiedAt),
    [message, scopeRef],
  );
  useSyncExternalStore(subscribeToSelection, noSnapshot, noSnapshot);
}
