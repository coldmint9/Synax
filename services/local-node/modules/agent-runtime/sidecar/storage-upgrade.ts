import { RuntimeSidecarError, type RuntimeSidecarClient } from './sidecar-client.js';
import { STORAGE_UPGRADING, type StorageUpgradeStatus } from './sidecar-protocol.js';





export function isStorageUpgrading(error: unknown): boolean {
  return error instanceof RuntimeSidecarError && error.code === STORAGE_UPGRADING;
}









export async function readStorageUpgradeStatus(
  client: RuntimeSidecarClient,
): Promise<StorageUpgradeStatus> {
  try {
    return await client.storageUpgradeStatus();
  } catch (error) {
    if (!isStorageUpgrading(error)) throw error;
    
    return { phase: 'importing', done: 0, total: 0, failed: 0 };
  }
}


const DEFAULT_BARRIER_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_BARRIER_INTERVAL_MS = 1_000;










export type StorageUpgradeBarrierOutcome =
  | { phase: 'ready' }
  | { phase: 'imported'; status: StorageUpgradeStatus }
  | { phase: 'stalled'; reason: 'timeout' | 'unavailable'; last: StorageUpgradeStatus | null; error?: unknown }
  | { phase: 'cancelled' };

export interface StorageUpgradeBarrierDeps {
  




  startServer(): Promise<void>;
  
  readStatus(): Promise<StorageUpgradeStatus>;
  
  refreshBusinessStore(): Promise<void>;
  timeoutMs?: number;
  intervalMs?: number;
  signal?: AbortSignal;
  now?(): number;
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
}











export async function crossStorageUpgradeBarrier(
  deps: StorageUpgradeBarrierDeps,
): Promise<StorageUpgradeBarrierOutcome> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? abortableSleep;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_BARRIER_TIMEOUT_MS;
  const intervalMs = deps.intervalMs ?? DEFAULT_BARRIER_INTERVAL_MS;

  let status: StorageUpgradeStatus;
  try {
    status = await deps.readStatus();
  } catch (error) {
    
    await deps.refreshBusinessStore();
    return { phase: 'ready' };
  }
  if (status.phase === 'ready') {
    await deps.refreshBusinessStore();
    return { phase: 'ready' };
  }
  
  
  
  if (status.phase === 'failed') {
    await deps.startServer();
    return { phase: 'stalled', reason: 'unavailable', last: status };
  }

  await deps.startServer();
  const deadline = now() + timeoutMs;
  let last: StorageUpgradeStatus = status;
  let failure: unknown;
  while (now() < deadline) {
    await sleep(intervalMs, deps.signal);
    if (deps.signal?.aborted) return { phase: 'cancelled' };
    try {
      last = await deps.readStatus();
      failure = undefined;
    } catch (error) {
      failure = error;
      continue;
    }
    if (last.phase === 'ready') {
      await deps.refreshBusinessStore();
      return { phase: 'imported', status: last };
    }
    if (last.phase === 'failed') {
      return { phase: 'stalled', reason: 'unavailable', last };
    }
    
    
  }
  if (deps.signal?.aborted) return { phase: 'cancelled' };
  return failure === undefined
    ? { phase: 'stalled', reason: 'timeout', last }
    : { phase: 'stalled', reason: 'unavailable', last, error: failure };
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    const onAbort = () => done();
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
