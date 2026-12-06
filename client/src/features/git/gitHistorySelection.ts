
const STORAGE_KEY = "synax-git-history-selection";
const MAX_ENTRIES = 40;

type SelectionMap = Record<string, string>;

const selectionKey = (projectId: string, rootId?: string) =>
  `${projectId}:${rootId ?? ""}`;

function readSelectionMap(): SelectionMap {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const map: SelectionMap = {};
    for (const [key, value] of Object.entries(parsed))
      if (typeof value === "string" && value) map[key] = value;
    return map;
  } catch {
    return {};
  }
}

function writeSelectionMap(map: SelectionMap): void {
  try {
    const keys = Object.keys(map);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES)))
      delete map[key];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
  }
}

export function readLastOpenedCommit(
  projectId: string,
  rootId?: string,
): string | null {
  return readSelectionMap()[selectionKey(projectId, rootId)] ?? null;
}

export function rememberOpenedCommit(
  projectId: string,
  rootId: string | undefined,
  commitId: string,
): void {
  if (!commitId) return;
  const map = readSelectionMap();
  const key = selectionKey(projectId, rootId);
  
  delete map[key];
  map[key] = commitId;
  writeSelectionMap(map);
}
