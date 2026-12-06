





export function readClientVersion(): Promise<string | null> {
  const api = (window as Window & { electronAPI?: { getAppVersion?: () => Promise<unknown> } }).electronAPI;
  if (!api?.getAppVersion) return Promise.resolve(null);
  return Promise.resolve()
    .then(() => api.getAppVersion?.())
    .then((value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 32) : null))
    .catch(() => null);
}
