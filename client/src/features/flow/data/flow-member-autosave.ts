import type { FlowMemberConfig } from "../../../../../packages/contracts/flow";
import { saveFlowMember } from "./flow-directory";

const SAVE_DELAY_MS = 400;


export function createFlowMemberAutosave(agentId: string, initial: FlowMemberConfig) {
  let savedDraft = initial;
  let savedKey = JSON.stringify(initial);
  let latest: { config: FlowMemberConfig; key: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<boolean> | undefined;
  let error: string | null = null;
  const listeners = new Set<() => void>();

  function setError(next: string | null) {
    if (error === next) return;
    error = next;
    for (const listener of listeners) listener();
  }

  async function writeLatest(): Promise<boolean> {
    try {
      while (latest && latest.key !== savedKey) {
        const { config, key } = latest;
        const prior = new Map(Object.entries(savedDraft));
        const next = new Map(Object.entries(config));
        const fields = [...next].filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(prior.get(key)));
        const clear = [...prior.keys()].filter(key => !next.has(key));
        await saveFlowMember(agentId, { ...Object.fromEntries(fields), ...(clear.length ? { clear } : {}) });
        savedDraft = config;
        savedKey = key;
      }
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      pending = undefined;
    }
  }

  
  function flush(): Promise<boolean> | undefined {
    clearTimeout(timer);
    if (pending) return pending;
    if (!latest || latest.key === savedKey) return;
    setError(null);
    pending = writeLatest();
    return pending;
  }

  return {
    schedule(config: FlowMemberConfig | null) {
      const key = config ? JSON.stringify(config) : null;
      if (key === (latest?.key ?? null)) return;
      latest = config && key !== null ? { config, key } : null;
      clearTimeout(timer);
      setError(null);
      if (latest && key !== savedKey && !pending) {
        timer = setTimeout(() => void flush(), SAVE_DELAY_MS);
      }
    },
    flush,
    getSnapshot: () => error,
    subscribe(listener: () => void) {
      listeners.add(listener);
      
      return () => { listeners.delete(listener); };
    },
  };
}
