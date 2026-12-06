import { useCallback, useSyncExternalStore } from "react";


export type SidebarView = "sessions" | "workspace";


export const SIDEBAR_VIEW_STORAGE_KEY = "synax-sessions-sidebar-view";

export function readSidebarView(): SidebarView {
  if (typeof window === "undefined") return "sessions";
  try {
    return window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY) === "workspace"
      ? "workspace"
      : "sessions";
  } catch {
    return "sessions";
  }
}

export function writeSidebarView(view: SidebarView): void {
  try {
    window.localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, view);
  } catch {
  }
  for (const listener of listeners) listener();
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}


export function useSidebarView(): [SidebarView, (view: SidebarView) => void] {
  const view = useSyncExternalStore(
    subscribe,
    readSidebarView,
    () => "sessions" as SidebarView,
  );
  const update = useCallback((next: SidebarView) => writeSidebarView(next), []);
  return [view, update];
}
