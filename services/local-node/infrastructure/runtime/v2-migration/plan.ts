







import fs from "node:fs/promises";
import path from "node:path";
import { isCarriedConfig } from "./config-state.js";
import { isWorkspaceState } from "./workspace-state-paths.js";





export const IMPORTED_MARKER = ".imported-from-v2";


export const SESSIONS_PREFIX = "runtime-sidecar/jsonl/sessions";








const SKIPPED_ROOT_ENTRIES = new Set([
  "logs",
  "cache",
  "session-search",
  "agent-home",
  "worktrees",
  "runtime-access-token",
  "readonly.lock",
  "upgraded-to-v3.json",
  "migration",
]);


const SKIPPED_SUBTREES = [
  
  `${SESSIONS_PREFIX}`,
  "runtime-sidecar/metrics",
  "runtime-sidecar/blobs",
  "git-mr/content-cache",
  "git-mr-content-locks",
  "computer-use",
] as const;


const SKIPPED_NAMES = new Set(["LOCK", IMPORTED_MARKER, ".DS_Store"]);







const SKIPPED_SUFFIXES = [".tmp", ".next", ".unseal", ".unseal.tmp", ".staged", ".bak"];

export type MigrationUnit =
  
  | { kind: "file"; relative: string; bytes: number }
  
  | { kind: "session"; relative: string; bytes: number; files: number };

export interface MigrationScan {
  units: MigrationUnit[];
  files: number;
  bytes: number;
}


export function isSkipped(relative: string): boolean {
  const segments = relative.split("/");
  if (segments.length === 1 && SKIPPED_ROOT_ENTRIES.has(segments[0])) return true;
  if (isSkippedName(segments[segments.length - 1])) return true;
  return SKIPPED_SUBTREES.some(
    (prefix) => relative === prefix || relative.startsWith(`${prefix}/`),
  );
}


export function isSessionDirectory(relative: string): boolean {
  if (!relative.startsWith(`${SESSIONS_PREFIX}/`)) return false;
  return relative.slice(SESSIONS_PREFIX.length + 1).split("/").length === 2;
}

async function entryBytes(target: string): Promise<{ bytes: number; files: number }> {
  const stats = await fs.lstat(target);
  if (stats.isSymbolicLink()) return { bytes: 0, files: 0 };
  if (!stats.isDirectory()) return { bytes: stats.size, files: 1 };
  let bytes = 0;
  let files = 0;
  for (const entry of await fs.readdir(target, { withFileTypes: true })) {
    if (isSkippedName(entry.name)) continue;
    const nested = await entryBytes(path.join(target, entry.name));
    bytes += nested.bytes;
    files += nested.files;
  }
  return { bytes, files };
}

function isSkippedName(name: string): boolean {
  return (
    SKIPPED_NAMES.has(name) ||
    SKIPPED_SUFFIXES.some((suffix) => name.endsWith(suffix))
  );
}





export async function scanV2(root: string): Promise<MigrationScan> {
  const scan: MigrationScan = { units: [], files: 0, bytes: 0 };
  const walk = async (directory: string, relative: string): Promise<void> => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (isSkipped(child)) continue;
      
      if (isWorkspaceState(child) || isCarriedConfig(child)) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory() && isSessionDirectory(child)) {
        const session = await entryBytes(absolute);
        if (session.files === 0) continue;
        scan.units.push({ kind: "session", relative: child, ...session });
        scan.files += session.files;
        scan.bytes += session.bytes;
        continue;
      }
      if (entry.isDirectory()) {
        await walk(absolute, child);
        continue;
      }
      const stats = await fs.lstat(absolute);
      if (stats.isSymbolicLink()) {
        scan.units.push({ kind: "file", relative: child, bytes: 0 });
        continue;
      }
      if (!stats.isFile()) continue;
      scan.units.push({ kind: "file", relative: child, bytes: stats.size });
      scan.files += 1;
      scan.bytes += stats.size;
    }
  };
  await walk(root, "");
  return scan;
}






export async function hasMigratableData(root: string): Promise<boolean> {
  const entries = await fs
    .readdir(root, { withFileTypes: true })
    .catch(() => null);
  if (!entries) return false;
  for (const entry of entries) {
    if (isSkipped(entry.name)) continue;
    
    const target = path.join(root, entry.name);
    if (entry.isDirectory() && !isSessionDirectory(entry.name)) {
      try {
        if ((await fs.readdir(target)).length > 0) return true;
      } catch {
        continue;
      }
      continue;
    }
    return true;
  }
  return false;
}
