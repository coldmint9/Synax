import { useSyncExternalStore } from "react";













const PORTAL_ROOT_ID = "headlessui-portal-root";
const OPEN_DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';

export const DIALOG_INERT_STALE_MS = 600;
const REPORT_STORAGE_KEY = "synax-interaction-guard";
const INERT_ATTRIBUTES = ["inert", "aria-hidden"];

export interface IsolationReport {
  at: string;
  roots: string[];
  inertElements: string[];
  openDialogs: number;
  portalChildren: number;
  topElementAtCenter: string;
  activeElement: string;
}


function shellRoots(): HTMLElement[] {
  const body = document.body;
  if (!body) return [];
  return Array.from(body.children).filter(
    (node): node is HTMLElement =>
      node instanceof HTMLElement &&
      node.id !== PORTAL_ROOT_ID &&
      node.tagName !== "SCRIPT" &&
      node.tagName !== "STYLE" &&
      node.tagName !== "LINK",
  );
}

function isIsolated(element: HTMLElement): boolean {
  return element.hasAttribute("inert") || element.getAttribute("aria-hidden") === "true";
}

function isolatedRoots(): HTMLElement[] {
  return shellRoots().filter(isIsolated);
}


function openDialogCount(roots: HTMLElement[]): number {
  let open = 0;
  document.querySelectorAll<HTMLElement>(OPEN_DIALOG_SELECTOR).forEach((node) => {
    if (roots.some((root) => root.contains(node))) return;
    if (node.hasAttribute("hidden")) return;
    if (node.getAttribute("aria-hidden") === "true") return;
    open += 1;
  });
  return open;
}

function describe(node: Element | null): string {
  if (!node) return "none";
  const element = node as HTMLElement;
  const id = element.id ? `#${element.id}` : "";
  const classes =
    typeof element.className === "string" && element.className.trim()
      ? `.${element.className.trim().split(/\s+/).slice(0, 3).join(".")}`
      : "";
  return `${element.tagName.toLowerCase()}${id}${classes}`;
}

function collectReport(roots: HTMLElement[], openDialogs: number): IsolationReport {
  const hit =
    typeof document.elementFromPoint === "function"
      ? document.elementFromPoint(
          Math.round(window.innerWidth / 2),
          Math.round(window.innerHeight / 2),
        )
      : null;
  return {
    at: new Date().toISOString(),
    roots: roots.map((root) => describe(root)),
    inertElements: Array.from(document.querySelectorAll("[inert]"))
      .slice(0, 8)
      .map((node) => describe(node)),
    openDialogs,
    portalChildren: document.getElementById(PORTAL_ROOT_ID)?.childElementCount ?? 0,
    topElementAtCenter: describe(hit),
    activeElement: describe(document.activeElement),
  };
}

function release(roots: HTMLElement[]): void {
  roots.forEach((root) => {
    root.removeAttribute("inert");
    (root as HTMLElement & { inert: boolean }).inert = false;
    root.removeAttribute("aria-hidden");
  });
}

function remember(report: IsolationReport): void {
  try {
    window.localStorage?.setItem(REPORT_STORAGE_KEY, JSON.stringify(report));
  } catch {
  }
}








function subscribeGuard(): () => void {
  let timer: number | null = null;
  let isolatedSince = 0;

  function stopTimer() {
    if (timer === null) return;
    window.clearTimeout(timer);
    timer = null;
  }

  function schedule() {
    if (timer !== null) return;
    timer = window.setTimeout(() => {
      timer = null;
      check(false);
    }, DIALOG_INERT_STALE_MS);
  }

  function check(forced: boolean) {
    const roots = isolatedRoots();
    if (roots.length === 0) {
      isolatedSince = 0;
      return;
    }
    const openDialogs = openDialogCount(roots);
    if (openDialogs > 0) {
      isolatedSince = 0;
      return;
    }
    const now = Date.now();
    if (!isolatedSince) isolatedSince = now;
    if (!forced && now - isolatedSince < DIALOG_INERT_STALE_MS) {
      schedule();
      return;
    }
    isolatedSince = 0;
    stopTimer();
    const report = collectReport(roots, openDialogs);
    release(roots);
    remember(report);
    console.warn("[interaction-guard] released a stale dialog isolation", report);
  }

  const observer = new MutationObserver(() => {
    if (isolatedRoots().length > 0) schedule();
  });
  observer.observe(document.body, { childList: true });
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: INERT_ATTRIBUTES,
  });

  const onPointerDown = () => check(true);
  const onFocus = () => check(false);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("focus", onFocus);
  check(false);

  return () => {
    stopTimer();
    observer.disconnect();
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("focus", onFocus);
  };
}

const GUARD_SNAPSHOT = 0;
const readGuardSnapshot = () => GUARD_SNAPSHOT;

export function useDialogInertRecovery() {
  useSyncExternalStore(subscribeGuard, readGuardSnapshot, readGuardSnapshot);
}
