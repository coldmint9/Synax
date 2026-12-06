import { useRef, useSyncExternalStore } from "react";
import { Minus, X } from "@/shared/ui/icons";
import { Maximize2, Minimize2 } from "lucide-react";

type WindowState = { maximized: boolean };

type DesktopWindowApi = {
  platform?: string;
  minimizeWindow?: () => Promise<boolean>;
  toggleMaximizeWindow?: () => Promise<boolean>;
  closeWindow?: () => Promise<boolean>;
  getWindowState?: () => Promise<WindowState>;
  onWindowStateChanged?: (callback: (state: WindowState) => void) => () => void;
};

function desktopWindowApi(): DesktopWindowApi | undefined {
  return (window as Window & { electronAPI?: DesktopWindowApi }).electronAPI;
}

interface WindowStateStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => boolean;
  getServerSnapshot: () => boolean;
}






function createWindowStateStore(api: DesktopWindowApi): WindowStateStore {
  let maximized = false;
  let stopNative: (() => void) | undefined;
  
  let generation = 0;
  const listeners = new Set<() => void>();
  const publish = (next: boolean) => {
    if (next === maximized) return;
    maximized = next;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => maximized,
    getServerSnapshot: () => false,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        const current = ++generation;
        void api.getWindowState?.().then(
          (state) => {
            if (current === generation) publish(state.maximized);
          },
          () => {},
        );
        stopNative = api.onWindowStateChanged?.((state) =>
          publish(state.maximized),
        );
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        generation += 1;
        stopNative?.();
        stopNative = undefined;
      };
    },
  };
}

function WindowsWindowChrome({ api }: { api: DesktopWindowApi }) {
  const storeRef = useRef<{
    api: DesktopWindowApi;
    store: WindowStateStore;
  } | null>(null);
  if (storeRef.current === null || storeRef.current.api !== api) {
    storeRef.current = { api, store: createWindowStateStore(api) };
  }
  const store = storeRef.current.store;
  const maximized = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );

  return (
    <div className="window-chrome" data-maximized={maximized}>
      <div className="window-chrome__controls" role="toolbar" aria-label="Window controls">
        <button
          type="button"
          className="window-chrome__button"
          aria-label="Minimize window"
          title="Minimize"
          onClick={() => void api.minimizeWindow?.()}
        >
          <Minus size={15} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="window-chrome__button"
          aria-label={maximized ? "Restore window" : "Maximize window"}
          title={maximized ? "Restore" : "Maximize"}
          onClick={() => void api.toggleMaximizeWindow?.()}
        >
          {maximized ? (
            <Minimize2 size={14} strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <Maximize2 size={14} strokeWidth={1.8} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className="window-chrome__button window-chrome__button--close"
          aria-label="Close window"
          title="Close"
          onClick={() => void api.closeWindow?.()}
        >
          <X size={15} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function WindowChrome() {
  const api = desktopWindowApi();
  
  
  if (api?.platform !== "win32") return null;
  return <WindowsWindowChrome api={api} />;
}
