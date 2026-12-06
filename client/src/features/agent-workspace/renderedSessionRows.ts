import { useSyncExternalStore } from "react";











export interface RenderedSessionRows {
  readonly ids: ReadonlySet<string>;
  
  readonly reports: number;
}

const EMPTY_IDS: ReadonlySet<string> = new Set();

const branches = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();
let version = 0;
let snapshotVersion = -1;
let snapshot: RenderedSessionRows = { ids: EMPTY_IDS, reports: 0 };

function publish(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}





export function reportRenderedSessionRows(
  key: string,
  sessionIds: readonly string[],
): void {
  const current = branches.get(key);
  if (current && sameIds(current, sessionIds)) return;
  branches.set(key, [...sessionIds]);
  publish();
}

export function clearRenderedSessionRows(key: string): void {
  if (branches.delete(key)) publish();
}


export function resetRenderedSessionRows(): void {
  if (branches.size === 0) return;
  branches.clear();
  publish();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function takeSnapshot(): RenderedSessionRows {
  if (snapshotVersion === version) return snapshot;
  const ids = new Set<string>();
  for (const rows of branches.values()) {
    for (const id of rows) ids.add(id);
  }
  snapshot = { ids, reports: branches.size };
  snapshotVersion = version;
  return snapshot;
}

export function useRenderedSessionRows(): RenderedSessionRows {
  return useSyncExternalStore(subscribe, takeSnapshot);
}
