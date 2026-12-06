import { useSyncExternalStore } from "react";
import {
  createFrameCoalescer,
  listen,
  type Cleanup,
} from "../../shared/core/dom";
import { macToolbarInsetPx } from "./macToolbarInset";
import { observeDocumentAppearance } from "./useMacWindowButtons";

type WindowState = {
  maximized: boolean;
  fullscreen?: boolean;
  zoomFactor?: number;
};

type ToolbarWindowApi = {
  platform?: string;
  getWindowState?: () => Promise<WindowState>;
  onWindowStateChanged?: (callback: (state: WindowState) => void) => () => void;
};

function desktopApi(): ToolbarWindowApi | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { electronAPI?: ToolbarWindowApi }).electronAPI;
}

function isMacDesktop(): boolean {
  return desktopApi()?.platform === "darwin";
}

function readUiScale(): number {
  if (typeof document === "undefined") return 1;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(
    "--ui-font-scale",
  );
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function computeInset(
  state: WindowState | null,
  uiScale: number,
): number | null {
  if (!isMacDesktop()) return null;
  return macToolbarInsetPx({
    fullscreen: Boolean(state?.fullscreen),
    zoomFactor: state?.zoomFactor,
    uiScale,
  });
}






let windowState: WindowState | null = null;
let uiScale = 1;
let inset: number | null = null;

let scaleLoaded = false;
const listeners = new Set<() => void>();
let stopNativeWindow: Cleanup | undefined;

let generation = 0;

function publish(next: number | null): void {
  if (next === inset) return;
  inset = next;
  for (const listener of listeners) listener();
}

function refreshInset(): void {
  uiScale = readUiScale();
  scaleLoaded = true;
  publish(computeInset(windowState, uiScale));
}

function attachNativeWindow(api: ToolbarWindowApi): Cleanup {
  const current = ++generation;
  const getWindowState = api.getWindowState;
  const pullWindowState = () => {
    void getWindowState?.()
      .then((next) => {
        if (current !== generation || !next) return;
        windowState = next;
        refreshInset();
      })
      .catch(() => undefined);
  };
  
  const frames = createFrameCoalescer(pullWindowState);
  const stopResize = listen(window, "resize", () => {
    refreshInset();
    frames.schedule();
  });
  const stopAppearance = observeDocumentAppearance(refreshInset);
  const stopNative = api.onWindowStateChanged?.((next) => {
    if (current !== generation) return;
    windowState = next;
    refreshInset();
  });
  pullWindowState();
  return () => {
    frames.cancel();
    stopResize?.();
    stopAppearance?.();
    stopNative?.();
  };
}

function subscribe(listener: () => void): Cleanup {
  const api = desktopApi();
  if (api?.platform !== "darwin") {
    publish(computeInset(windowState, uiScale));
    return () => {};
  }
  listeners.add(listener);
  if (listeners.size === 1) {
    refreshInset();
    stopNativeWindow = attachNativeWindow(api);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    generation += 1;
    stopNativeWindow?.();
    stopNativeWindow = undefined;
    
    
    windowState = null;
    scaleLoaded = false;
  };
}

function getSnapshot(): number | null {
  if (!isMacDesktop()) return null;
  if (!scaleLoaded) {
    
    
    uiScale = readUiScale();
    scaleLoaded = true;
    inset = computeInset(windowState, uiScale);
  }
  return inset;
}





export function useMacToolbarInset(): number | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
