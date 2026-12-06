import { apiFetch } from "./origin";


export interface RemoteDirectoryEntry {
  name: string;
  path: string;
  hidden: boolean;
}


export interface RemoteDirectoryListing {
  path: string;
  name: string;
  parent: string | null;
  home: string;
  shortcuts: string[];
  entries: RemoteDirectoryEntry[];
  truncated: boolean;
}

export interface ListDirectoryOptions {
  
  showHidden?: boolean;
  
  showIgnored?: boolean;
  signal?: AbortSignal;
  locationKind?: "host" | "wsl";
  distribution?: string;
}









export async function listRemoteDirectories(
  path?: string,
  options: ListDirectoryOptions = {},
): Promise<RemoteDirectoryListing> {
  const query = new URLSearchParams();
  if (path) query.set("path", path);
  if (options.locationKind) query.set("locationKind", options.locationKind);
  if (options.distribution) query.set("distribution", options.distribution);
  if (options.showHidden) query.set("showHidden", "1");
  if (options.showIgnored) query.set("showIgnored", "1");
  const suffix = query.toString();

  const resp = await apiFetch(`/api/fs/list${suffix ? `?${suffix}` : ""}`, {
    signal: options.signal,
  });
  if (!resp.ok) {
    const body = (await resp
      .json()
      .catch(() => ({ error: resp.statusText }))) as { error?: string };
    throw new Error(body.error || `HTTP ${resp.status}`);
  }
  return resp.json() as Promise<RemoteDirectoryListing>;
}


export interface CreatedRemoteDirectory {
  path: string;
  created: boolean;
}








export async function createRemoteDirectory(
  path: string,
): Promise<CreatedRemoteDirectory> {
  const resp = await apiFetch("/api/fs/mkdir", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
  if (!resp.ok) {
    const body = (await resp
      .json()
      .catch(() => ({ error: resp.statusText }))) as { error?: string };
    throw new Error(body.error || `HTTP ${resp.status}`);
  }
  return resp.json() as Promise<CreatedRemoteDirectory>;
}
