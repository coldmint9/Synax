import { useCallback } from "react";
import {
  useNotificationStore,
  type NotificationType,
} from "../state/notificationStore";
import { errorNotificationId } from "../lib/errors";
import { isRuntimeResourceGone } from "../lib/runtimeResourceRegistry";








const TOAST_SELECTOR = '[data-error-toast="toast"]';




const ALERT_REGION_SELECTOR =
  '[role="alert"], [data-error], [class*="error"], [class*="Error"]';
const SCAN_SELECTOR = `${TOAST_SELECTOR}, ${ALERT_REGION_SELECTOR}`;
const TOAST_SOURCE_ATTRIBUTE = "data-synax-error-toast-source";

const TOOL_ROW_ATTRIBUTE = "[data-tool-status]";

const OPT_OUT_ATTRIBUTE = "data-error-toast";

const TONE_ATTRIBUTE = "data-error-toast-tone";
const WARNING_HINT = /(?:^|\s)(?:text|border|bg|ring)-warning(?:\/\d+)?(?:\s|$)/;

function isSuppressed(element: HTMLElement): boolean {
  return element.closest(`[${OPT_OUT_ATTRIBUTE}="off"]`) !== null;
}


const MISSING_RUNTIME_RESOURCE = /^Agent runtime resource not found:\s*(\S+)/i;






function isDeletedRuntimeResource(message: string): boolean {
  const match = MISSING_RUNTIME_RESOURCE.exec(message);
  return Boolean(match && isRuntimeResourceGone(match[1]));
}

function toneFor(element: HTMLElement): NotificationType {
  const explicit = element
    .closest<HTMLElement>(`[${TONE_ATTRIBUTE}]`)
    ?.getAttribute(TONE_ATTRIBUTE);
  if (explicit === "warning" || explicit === "info") return explicit;
  return WARNING_HINT.test(element.getAttribute("class") ?? "")
    ? "warning"
    : "error";
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function getMessage(element: HTMLElement): string {
  const copy = element.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("button").forEach((button) => button.remove());
  return normalizeText(copy.textContent ?? "");
}

function getActions(element: HTMLElement) {
  return Array.from(element.querySelectorAll<HTMLButtonElement>("button"))
    .map((button) => ({
      label: normalizeText(button.textContent || button.getAttribute("aria-label") || ""),
      onClick: () => button.click(),
    }))
    .filter((action) => action.label)
    .slice(0, 3);
}

function hideSource(element: HTMLElement): void {
  element.setAttribute(TOAST_SOURCE_ATTRIBUTE, "true");
  element.setAttribute("aria-hidden", "true");
  element.style.setProperty("display", "none", "important");
}





function promote(
  element: HTMLElement,
  processed: WeakMap<HTMLElement, string>,
): void {
  if (
    isSuppressed(element) ||
    element.hasAttribute(TOAST_SOURCE_ATTRIBUTE) ||
    element.closest("[data-synax-toast]") ||
    
    element.closest(TOOL_ROW_ATTRIBUTE) ||
    element.parentElement?.closest(TOAST_SELECTOR)
  ) {
    return;
  }

  const message = getMessage(element);
  if (!message || processed.get(element) === message) return;
  processed.set(element, message);
  if (isDeletedRuntimeResource(message)) return;

  const actions = getActions(element);
  useNotificationStore.getState().pushAggregated({
    id: errorNotificationId(message),
    type: toneFor(element),
    message,
    actions: actions.length > 0 ? actions : undefined,
    duration: actions.length > 0 ? 0 : 5000,
  });
}





function cleanupDeletedResource(
  element: HTMLElement,
  processed: WeakMap<HTMLElement, string>,
): void {
  if (isSuppressed(element)) return;
  const region =
    element.closest<HTMLElement>(ALERT_REGION_SELECTOR) ?? element;
  if (region.hasAttribute(TOAST_SOURCE_ATTRIBUTE)) return;
  const message = getMessage(region);
  if (!message || processed.get(region) === message) return;
  if (!isDeletedRuntimeResource(message)) return;
  processed.set(region, message);
  hideSource(region);
}

function visit(
  element: HTMLElement,
  processed: WeakMap<HTMLElement, string>,
): void {
  if (element.matches(TOAST_SELECTOR)) {
    promote(element, processed);
    return;
  }
  cleanupDeletedResource(element, processed);
}

function scan(root: ParentNode, processed: WeakMap<HTMLElement, string>): void {
  const direct = root instanceof HTMLElement && root.matches(SCAN_SELECTOR);
  if (direct) {
    visit(root as HTMLElement, processed);
  }
  if (!direct && !root.querySelector(SCAN_SELECTOR)) return;
  root.querySelectorAll<HTMLElement>(SCAN_SELECTOR).forEach((element) => {
    visit(element, processed);
  });
}






export function ErrorToastBridge() {
  
  
  
  const attachBridge = useCallback((node: HTMLSpanElement | null) => {
    if (!node) return undefined;
    const processed = new WeakMap<HTMLElement, string>();
    scan(document.body, processed);

    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "childList") {
          record.addedNodes.forEach((added) => {
            if (added instanceof HTMLElement) scan(added, processed);
          });
        }
        const target = record.target instanceof HTMLElement
          ? record.target.closest<HTMLElement>(SCAN_SELECTOR)
          : null;
        if (target) visit(target, processed);
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return <span hidden aria-hidden="true" ref={attachBridge} />;
}
