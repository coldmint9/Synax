






import { useRef, useSyncExternalStore, type ReactNode } from "react";
import type { MigrationSnapshot } from "../../../../services/local-node/infrastructure/runtime/v2-migration/contracts";
import { acquirePoller } from "../../shared/core/scheduler";
import { dataMigrationApi } from "../../adapters/transport/dataMigration";
import { DataMigrationScreen } from "./DataMigrationScreen";
import { restartAfterMigration } from "./restart";


const POLL_INTERVAL_MS = 800;
const POLLER_KEY = "data-migration-gate";

interface MigrationView {
  readonly migration: MigrationSnapshot | null;
  readonly released: boolean;
}

const INITIAL_VIEW: MigrationView = Object.freeze({
  migration: null,
  released: false,
});

interface MigrationGateStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): MigrationView;
  start(): void;
  retry(): void;
}









function createMigrationGateStore(): MigrationGateStore {
  let view = INITIAL_VIEW;
  let subscribed = false;
  let generation = 0;
  let startRequested = false;
  let restartRequested = false;
  let releasePoll: (() => void) | null = null;
  const listeners = new Set<() => void>();

  function publish(next: MigrationView) {
    if (
      next.migration === view.migration &&
      next.released === view.released
    )
      return;
    view = next;
    for (const listener of [...listeners]) listener();
  }

  function release() {
    publish({ migration: view.migration, released: true });
  }

  function stopPolling() {
    releasePoll?.();
    releasePoll = null;
  }

  function apply(next: MigrationSnapshot) {
    if (!subscribed) return;
    publish({ migration: next, released: view.released });
    if (next.state === "running") {
      if (!releasePoll)
        releasePoll = acquirePoller(POLLER_KEY, POLL_INTERVAL_MS, poll);
    } else {
      stopPolling();
    }
    
    if (
      next.state === "not-needed" ||
      (next.state === "done" && !startRequested)
    ) {
      release();
    }
    
    
    if (
      next.state === "done" &&
      startRequested &&
      !restartRequested
    ) {
      restartRequested = true;
      if (!restartAfterMigration()) window.location.reload();
    }
  }

  function poll() {
    void dataMigrationApi
      .status()
      .then(apply)
      .catch(() => undefined);
  }

  function start() {
    if (startRequested) return;
    startRequested = true;
    void dataMigrationApi.start().then(apply, () => {
      startRequested = false;
      
      release();
    });
  }

  return {
    getSnapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size > 1) {
        return () => {
          listeners.delete(listener);
        };
      }
      subscribed = true;
      const token = ++generation;
      dataMigrationApi.status().then(
        (next) => {
          if (subscribed && token === generation) apply(next);
        },
        (error) => {
          if (!subscribed || token !== generation) return;
          
          console.warn(
            "[data-migration] status probe failed; opening the app",
            error,
          );
          release();
        },
      );
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size > 0) return;
        subscribed = false;
        generation += 1;
        stopPolling();
      };
    },
    start,
    retry() {
      startRequested = false;
      start();
    },
  };
}

export function DataMigrationGate({ children }: { children: ReactNode }) {
  const storeRef = useRef<MigrationGateStore | null>(null);
  if (storeRef.current === null) storeRef.current = createMigrationGateStore();
  const store = storeRef.current;
  const { migration, released } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );

  if (released) return <>{children}</>;
  if (!migration) return <main className="data-migration" aria-busy="true" />;
  return (
    <DataMigrationScreen
      migration={migration}
      onStart={store.start}
      onRetry={store.retry}
    />
  );
}
