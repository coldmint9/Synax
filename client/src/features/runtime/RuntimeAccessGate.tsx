import { RuntimeSkeleton } from "./RuntimeSkeleton";
import { initApiOrigin } from "../../adapters/transport/originConfig";
import { startApiConnectivityMonitor } from "../../shared/lib/apiConnectivity";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  enableRuntimeAuth,
  ensureRuntimeAuthentication,
  RUNTIME_AUTH_REQUIRED,
  setRuntimeAccessToken,
} from "../../adapters/transport/runtimeAuth";
import { useApiConnectivityStore } from "../../shared/lib/apiConnectivity";
import { listen } from "../../shared/core/dom";
import { useLocale } from "../../shared/hooks/useLocale";

interface RuntimeAuthView {
  readonly ready: boolean;
  readonly busy: boolean;
  readonly needsToken: boolean;
  readonly error: string | null;
}

const INITIAL_VIEW: RuntimeAuthView = Object.freeze({
  ready: false,
  busy: true,
  needsToken: false,
  error: null,
});

interface RuntimeAuthStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): RuntimeAuthView;
  connect(): Promise<boolean>;
}









function createRuntimeAuthStore(): RuntimeAuthStore {
  let view = INITIAL_VIEW;
  let subscribed = false;
  let generation = 0;
  let stopMonitor: (() => void) | null = null;
  const listeners = new Set<() => void>();

  function syncMonitor() {
    if (view.ready && !stopMonitor) {
      stopMonitor = startApiConnectivityMonitor();
    } else if (!view.ready && stopMonitor) {
      stopMonitor();
      stopMonitor = null;
    }
  }

  function publish(patch: Partial<RuntimeAuthView>) {
    const next = { ...view, ...patch };
    if (
      next.ready === view.ready &&
      next.busy === view.busy &&
      next.needsToken === view.needsToken &&
      next.error === view.error
    )
      return;
    view = next;
    for (const listener of [...listeners]) listener();
    syncMonitor();
  }

  async function connect(): Promise<boolean> {
    enableRuntimeAuth();
    const token = ++generation;
    publish({ busy: true, error: null, needsToken: false });
    try {
      await initApiOrigin();
      await ensureRuntimeAuthentication();
      if (!subscribed || token !== generation) return false;
      useApiConnectivityStore.getState().markSuccess();
      publish({ ready: true, busy: false, error: null, needsToken: false });
      return true;
    } catch (cause) {
      if (!subscribed || token !== generation) return false;
      const desktop = (
        window as Window & {
          electronAPI?: { getRuntimeToken?: unknown };
        }
      ).electronAPI;
      publish({
        error: cause instanceof Error ? cause.message : "Runtime unavailable.",
        needsToken: Boolean(
          !desktop?.getRuntimeToken &&
            cause instanceof Error &&
            "code" in cause &&
            cause.code === "AUTH_REQUIRED",
        ),
        ready: false,
        busy: false,
      });
      return false;
    }
  }

  return {
    getSnapshot: () => view,
    connect,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size > 1) {
        return () => {
          listeners.delete(listener);
        };
      }
      subscribed = true;
      const stopListening = listen(window, RUNTIME_AUTH_REQUIRED, () => {
        publish({ ready: false });
        void connect();
      });
      void connect();
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size > 0) return;
        subscribed = false;
        generation += 1;
        stopListening?.();
        stopMonitor?.();
        stopMonitor = null;
      };
    },
  };
}

export function RuntimeAccessGate({ children }: { children: ReactNode }) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const storeRef = useRef<RuntimeAuthStore | null>(null);
  if (storeRef.current === null) storeRef.current = createRuntimeAuthStore();
  const store = storeRef.current;
  const { ready, busy, needsToken, error } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const [token, setToken] = useState("");
  if (ready) return children;
  if (busy) return <RuntimeSkeleton />;
  return (
    <main className="app-viewport flex items-center justify-center bg-background p-6 text-foreground">
      <form
        className="w-full max-w-sm space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (token) setRuntimeAccessToken(token);
          void store.connect().then((connected) => {
            if (connected) setToken("");
          });
        }}
      >
        <h1 className="text-lg font-semibold">{zh ? "连接运行服务" : "Connect to runtime"}</h1>
        <p role="status" className="text-sm text-muted-foreground">
          {needsToken
            ? zh
              ? "需要连接授权的运行服务。令牌仅保留在本次页面内存中。"
              : "Connect to an authorized runtime. Tokens are kept only in this page’s memory."
            : zh
              ? "暂时无法连接运行服务，请重试。"
              : "The runtime is unavailable. Please retry."}
        </p>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        {!busy && (
          <>
            {needsToken && (
              <label className="block text-sm">
                {zh
                  ? "Runtime 访问令牌（非模型 API Key）"
                  : "Runtime access token (not a model API key)"}
                <input
                  type="password"
                  autoComplete="off"
                  aria-label="Runtime access token"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  className="mt-2 h-10 w-full rounded-lg border border-border bg-background px-3"
                />
              </label>
            )}
            <button
              type="submit"
              className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground"
            >
              {needsToken ? (zh ? "连接" : "Connect") : (zh ? "重新连接" : "Reconnect")}
            </button>
          </>
        )}
      </form>
    </main>
  );
}
