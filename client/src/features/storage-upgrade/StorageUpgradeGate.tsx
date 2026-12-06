import { useSyncExternalStore, type ReactNode } from "react";
import { storageUpgradeApi, type StorageUpgradeSnapshot } from "../../adapters/transport/storageUpgrade";
import { restartAfterMigration } from "../data-migration/restart";
import { StorageUpgradeScreen } from "./StorageUpgradeScreen";


const POLL_INTERVAL_MS = 800;













interface GateState {
  status: StorageUpgradeSnapshot | null;
}

let state: GateState = { status: null };

let waiting = false;
let timer: number | undefined;
let inFlight = false;

let generation = 0;
const listeners = new Set<() => void>();

function publish(next: GateState): void {
  state = next;
  for (const listener of listeners) listener();
}

function stop(): void {
  generation += 1;
  inFlight = false;
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timer = undefined;
  }
}

function schedule(interval: number): void {
  const id = generation;
  timer = window.setTimeout(() => {
    timer = undefined;
    void poll(id);
  }, interval);
}

async function poll(id: number): Promise<void> {
  inFlight = true;
  try {
    const next = await storageUpgradeApi.status();
    if (id !== generation) return;
    if (next.phase === "ready") {
      publish({ status: null });
      stop();
      return;
    }
    waiting = true;
    publish({ status: next });
    schedule(POLL_INTERVAL_MS);
  } catch {
    if (id !== generation) return;
    
    
    if (!waiting) return;
    schedule(POLL_INTERVAL_MS);
  } finally {
    if (id === generation) inFlight = false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && !inFlight && timer === undefined) {
    void poll(generation);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

function getSnapshot(): StorageUpgradeSnapshot | null {
  return state.status;
}


export function resetStorageUpgradeGateForTests(): void {
  stop();
  waiting = false;
  state = { status: null };
  listeners.clear();
}

export function StorageUpgradeGate({ children }: { children: ReactNode }) {
  const status = useSyncExternalStore(subscribe, getSnapshot);
  if (!status) return <>{children}</>;
  return (
    <StorageUpgradeScreen
      status={status}
      onRetry={() => {
        if (!restartAfterMigration()) window.location.reload();
      }}
    />
  );
}
