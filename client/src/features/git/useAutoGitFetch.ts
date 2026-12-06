import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { projectApi } from "../../adapters/transport/project";
import { acquirePoller } from "../../shared/core/scheduler";








const STORAGE_KEY = "synax:git:auto-fetch";
export const AUTO_FETCH_INTERVAL_MS = 60_000;

export function readAutoFetchPreference(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
}

function writeAutoFetchPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    
  }
}


export function useAutoFetchPreference(): [boolean, (next: boolean) => void] {
  const [enabled, setEnabled] = useState(readAutoFetchPreference);
  const toggle = useCallback((next: boolean) => {
    setEnabled(next);
    writeAutoFetchPreference(next);
  }, []);
  return [enabled, toggle];
}





const lastCheckAt = new Map<string, number>();
const MIN_CHECK_GAP_MS = 20_000;





interface AutoFetchChannel {
  readonly key: string;
  readonly projectId: string;
  readonly rootId: string | undefined;
  readonly listeners: Set<() => void>;
  running: boolean;
  release: (() => void) | null;
}

const channels = new Map<string, AutoFetchChannel>();

function runCheck(channel: AutoFetchChannel, force: boolean): void {
  if (channel.running) return;
  if (typeof document !== "undefined" && document.hidden) return;
  const last = lastCheckAt.get(channel.key) ?? 0;
  if (!force && Date.now() - last < MIN_CHECK_GAP_MS) return;
  channel.running = true;
  lastCheckAt.set(channel.key, Date.now());
  let request: Promise<{ fetchedAt: string }>;
  try {
    request = projectApi.gitFetchRemoteRefs(channel.projectId, channel.rootId);
  } catch {
    
    channel.running = false;
    return;
  }
  void request
    .then(
      () => {
        
        if (channels.get(channel.key) !== channel) return;
        for (const listener of [...channel.listeners]) listener();
      },
      () => {
        
      },
    )
    .finally(() => {
      channel.running = false;
    });
}


const noSnapshot = () => null;

export function useAutoGitFetch({
  projectId,
  rootId,
  enabled,
  onFetched,
}: {
  projectId: string | null | undefined;
  rootId?: string;
  enabled: boolean;
  onFetched: () => void;
}) {
  const fetched = useRef(onFetched);
  fetched.current = onFetched;
  const notify = useCallback(() => fetched.current(), []);

  const subscribe = useCallback(
    (_onStoreChange: () => void) => {
      if (!projectId || !enabled) return () => {};
      const key = `${projectId}:${rootId ?? ""}`;
      let channel = channels.get(key);
      if (!channel) {
        channel = {
          key,
          projectId,
          rootId,
          listeners: new Set(),
          running: false,
          release: null,
        };
        channels.set(key, channel);
      }
      const current = channel;
      current.listeners.add(notify);
      if (!current.release) {
        
        runCheck(current, false);
        
        
        current.release = acquirePoller(
          `git-auto-fetch:${key}`,
          AUTO_FETCH_INTERVAL_MS,
          () => runCheck(current, true),
          {
            onResume: () => runCheck(current, false),
          },
        );
      }
      return () => {
        current.listeners.delete(notify);
        if (current.listeners.size > 0) return;
        current.release?.();
        current.release = null;
        channels.delete(key);
      };
    },
    [projectId, rootId, enabled, notify],
  );

  useSyncExternalStore(subscribe, noSnapshot, noSnapshot);
}
