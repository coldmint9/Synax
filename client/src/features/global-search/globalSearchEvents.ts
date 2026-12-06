






const OPEN_EVENT = "global-search:open";

export function requestGlobalSearch(): void {
  document.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

export function subscribeGlobalSearch(listener: () => void): () => void {
  document.addEventListener(OPEN_EVENT, listener);
  return () => document.removeEventListener(OPEN_EVENT, listener);
}
