import { useCallback, useState, useSyncExternalStore } from "react";
import { runtimeMedia, type RuntimeAsset } from "../../adapters/transport/runtimeMedia";

export interface MediaAssetState {
  asset?: RuntimeAsset;
  
  url?: string;
  
  textContent?: string;
  error: string;
}










const resolved = new Map<string, { asset: RuntimeAsset; url?: string; textContent?: string }>();

const MAX_RESOLVED = 48;

function remember(
  id: string,
  value: { asset: RuntimeAsset; url?: string; textContent?: string },
): void {
  resolved.delete(id);
  resolved.set(id, value);
  while (resolved.size > MAX_RESOLVED) {
    const oldest = resolved.keys().next().value;
    if (oldest === undefined) break;
    const stale = resolved.get(oldest);
    resolved.delete(oldest);
    if (stale?.url) URL.revokeObjectURL(stale.url);
  }
}


export function peekMediaAsset(id: string | undefined) {
  return id ? resolved.get(id) : undefined;
}


export function clearMediaAssetCache(): void {
  for (const value of resolved.values()) {
    if (value.url) URL.revokeObjectURL(value.url);
  }
  resolved.clear();
}


const noop = () => {};








export function useMediaAsset(id?: string, initialAsset?: RuntimeAsset) {
  const [state, setState] = useState<MediaAssetState>(() => {
    const cached = peekMediaAsset(id);
    return cached
      ? { asset: cached.asset, url: cached.url, textContent: cached.textContent, error: "" }
      : { asset: initialAsset, error: "" };
  });
  const [attempt, setAttempt] = useState(0);

  




  const subscribe = useCallback(() => {
    if (!id) {
      setState({ asset: initialAsset, error: "" });
      return noop;
    }
    const cached = peekMediaAsset(id);
    if (cached?.url !== undefined) {
      setState({ asset: cached.asset, url: cached.url, textContent: cached.textContent, error: "" });
      return noop;
    }
    const controller = new AbortController();
    let objectUrl: string | undefined;
    
    setState({ asset: cached?.asset ?? initialAsset, error: "" });
    void runtimeMedia
      .metadata(id)
      .then(async ({ asset }) => {
        if (controller.signal.aborted) return;
        setState((current) => ({ ...current, asset, error: "" }));
        const blob = await runtimeMedia.blob(id, controller.signal);
        if (controller.signal.aborted) return;
        const textContent =
          asset.mediaType === "text/plain" ? await blob.text() : undefined;
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        remember(id, { asset, url: objectUrl, textContent });
        setState({ asset, url: objectUrl, textContent, error: "" });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        
        setState((current) => ({
          ...current,
          error: error instanceof Error ? error.message : String(error),
        }));
      });
    return () => {
      controller.abort();
      
      if (objectUrl && peekMediaAsset(id)?.url !== objectUrl)
        URL.revokeObjectURL(objectUrl);
    };
  }, [id, attempt, initialAsset]);
  useSyncExternalStore(subscribe, () => state, () => state);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return { ...state, retry };
}
