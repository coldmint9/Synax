






import fs from "node:fs/promises";
import path from "node:path";
import type { MigrationSnapshot, MigrationStateFile } from "./contracts.js";

export const MIGRATION_DIR = "migration";
export const MIGRATION_STATE_NAME = "v2-import.json";

export function migrationStatePath(dataRoot: string): string {
  return path.join(dataRoot, MIGRATION_DIR, MIGRATION_STATE_NAME);
}

export async function readStateFile(
  dataRoot: string,
): Promise<MigrationStateFile | null> {
  try {
    const raw = await fs.readFile(migrationStatePath(dataRoot), "utf8");
    const parsed = JSON.parse(raw) as MigrationStateFile;
    if (!parsed || typeof parsed !== "object" || typeof parsed.state !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}


export async function writeStateFile(
  dataRoot: string,
  state: MigrationStateFile,
): Promise<void> {
  const target = migrationStatePath(dataRoot);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}`;
  await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await fs.rename(temporary, target);
}


export function emptySnapshot(
  from: string,
  to: string,
  version: string | null,
  fresh = false,
): MigrationSnapshot {
  return {
    state: "not-needed",
    fresh,
    stage: "idle",
    version,
    from,
    to,
    entries: { total: 0, copied: 0, skipped: 0, failed: 0 },
    files: { total: 0, copied: 0 },
    bytes: { total: 0, copied: 0 },
    current: null,
    startedAt: null,
    finishedAt: null,
    error: null,
    resumed: false,
  };
}

export function snapshotFromFile(
  file: MigrationStateFile,
  version: string | null,
): MigrationSnapshot {
  return {
    state: file.state,
    stage: file.stage,
    version: file.version ?? version,
    from: file.from,
    to: file.to,
    entries: file.entries,
    files: file.files,
    bytes: file.bytes,
    current: null,
    startedAt: file.startedAt,
    finishedAt: file.finishedAt,
    error: file.error,
    resumed: false,
    fresh: file.fresh ?? false,
  };
}
