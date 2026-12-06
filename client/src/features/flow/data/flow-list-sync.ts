import { useCallback, useSyncExternalStore } from "react";
import { onApiRecovery } from "../../../shared/lib/apiConnectivity";
import { getFlowOutbox } from "./flow-outbox";
import { refreshFlowDirectory } from "./flow-directory";
import { createFlowSync, type FlowSync } from "./flow-sync";


const DIRECTORY_RETRY_DELAYS_MS = [500, 1_000, 2_000, 5_000];

let shared: FlowSync | null = null;
let refs = 0;

let stopWatch: (() => void) | null = null;

const noSnapshot = () => null;

function watchDirectory() {
  let cancelled = false;
  let reading = false;
  let dirty = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function read(attempt = 0, afterChange = false): Promise<void> {
    if (cancelled) return;
    if (reading) {
      dirty = true;
      return;
    }
    clearTimeout(retry);
    reading = true;
    const ok = await refreshFlowDirectory(afterChange);
    reading = false;
    if (cancelled) return;
    if (dirty) {
      dirty = false;
      void read(0, true);
    } else if (!ok && attempt < DIRECTORY_RETRY_DELAYS_MS.length) {
      retry = setTimeout(() => void read(attempt + 1), DIRECTORY_RETRY_DELAYS_MS[attempt]);
    }
  }

  
  function invalidate() {
    if (cancelled) return;
    void read(0, true);
    void shared?.reload();
  }

  void read();
  const stopRecovery = onApiRecovery(invalidate);
  return {
    invalidate,
    stop() {
      cancelled = true;
      clearTimeout(retry);
      stopRecovery();
    },
  };
}






export function retainFlowListSync(): () => void {
  if (!shared) {
    getFlowOutbox();
    const directory = watchDirectory();
    stopWatch = directory.stop;
    shared = createFlowSync(undefined, directory.invalidate);
    void shared.start();
  }
  refs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    refs -= 1;
    if (refs > 0) return;
    stopWatch?.();
    stopWatch = null;
    shared?.stop();
    shared = null;
    refs = 0;
  };
}


export function resetFlowListSyncForTests(): void {
  stopWatch?.();
  stopWatch = null;
  shared?.stop();
  shared = null;
  refs = 0;
}





export function useFlowListSync(enabled: boolean): void {
  const subscribe = useCallback(
    () => (enabled ? retainFlowListSync() : () => {}),
    [enabled],
  );
  useSyncExternalStore(subscribe, noSnapshot, noSnapshot);
}
