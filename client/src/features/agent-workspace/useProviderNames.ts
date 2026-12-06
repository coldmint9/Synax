import { useSyncExternalStore } from "react";
import { configApi } from "../../adapters/transport/config";
import type { ProviderDef } from "../../shared/contracts/config";


const EMPTY_PROVIDERS: ProviderDef[] = [];
const listeners = new Set<() => void>();

let cached: ProviderDef[] | null = null;
let inflight: Promise<ProviderDef[]> | null = null;

function publish(): void {
  for (const listener of listeners) listener();
}


export function loadProviderNames(): Promise<ProviderDef[]> {
  if (cached) return Promise.resolve(cached);
  if (inflight) return inflight;
  inflight = configApi
    .listProviders()
    .then((result) => {
      cached = result.providers;
      publish();
      return cached;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}


export function resetProviderNamesCacheForTests(): void {
  cached = null;
  inflight = null;
}


function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!cached) void loadProviderNames().catch(() => {});
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ProviderDef[] {
  return cached ?? EMPTY_PROVIDERS;
}

export function useProviderNames(): ProviderDef[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}







export function splitProviderModel(
  model: string | null | undefined,
  providers: ProviderDef[],
): { provider: string | null; model: string | null } {
  const reference = model?.trim();
  if (!reference) return { provider: null, model: null };
  const separator = reference.indexOf("/");
  if (separator <= 0 || separator === reference.length - 1)
    return { provider: null, model: reference };
  const providerId = reference.slice(0, separator);
  return {
    provider:
      providers.find((item) => item.id === providerId)?.label ?? providerId,
    model: reference.slice(separator + 1),
  };
}






export function formatModelDisplayName(
  model: string | null | undefined,
  providers: ProviderDef[],
): string | null {
  const reference = model?.trim();
  if (!reference) return null;
  const separator = reference.indexOf("/");
  if (separator <= 0 || separator === reference.length - 1) return reference;
  const provider = providers.find(
    (item) => item.id === reference.slice(0, separator),
  );
  
  if (!provider?.label) return reference;
  return `${provider.label}/${reference.slice(separator + 1)}`;
}
