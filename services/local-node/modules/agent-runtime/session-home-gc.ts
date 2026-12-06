import fs from "node:fs/promises";
import path from "node:path";
import { getGlobalConfig } from "../../infrastructure/runtime/config/config-store.js";
import { DATA_ROOT } from "../../infrastructure/runtime/env.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import { SANDBOX_DIRECTORY } from "./python-execution/limits.js";
import { PROCESS_SCRATCH_DIRECTORY } from "./process-scratch.js";
import { agentRuntimeStore } from "./session-store.js";
import { sessionHomeName } from "./tools/session-home.js";

const DAY_MS = 86_400_000;
const DEFAULT_KEEP_DAYS = 7;






export const SESSION_CACHE_ROOTS = ["agent-home", SANDBOX_DIRECTORY, PROCESS_SCRATCH_DIRECTORY] as const;






const MAX_DELETIONS_PER_RESIDENT_PASS = 25;

export interface SessionHomeGcEntry {
  root: string;
  name: string;
  path: string;
  ageDays: number;
  reason: "empty" | "expired";
  bytes?: number;
}

export interface SessionHomeGcReport {
  dryRun: boolean;
  scanned: number;
  kept: number;
  deleted: SessionHomeGcEntry[];
  freedBytes: number;
}

export interface SessionHomeGcOptions {
  
  dataRoot?: string;
  




  liveNames?: ReadonlySet<string>;
  now?: number;
  
  keepDays?: number | null;
  dryRun?: boolean;
  maxDeletions?: number;
  
  measureBytes?: boolean;
}


export function liveSessionHomeNames(): ReadonlySet<string> {
  return new Set(
    agentRuntimeStore
      .listSessions({ limit: Infinity })
      .map((session) => sessionHomeName(session.id)),
  );
}

async function directoryBytes(directory: string): Promise<number> {
  let total = 0;
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop() as string;
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(target);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        total += (await fs.lstat(target)).size;
      } catch {
        
      }
    }
  }
  return total;
}

async function collectionReason(
  directory: string,
  cutoff: number,
): Promise<{ reason: SessionHomeGcEntry["reason"]; mtimeMs: number } | null> {
  let info;
  try {
    info = await fs.lstat(directory);
  } catch {
    return null;
  }
  
  if (!info.isDirectory()) return null;
  let entries;
  try {
    entries = await fs.readdir(directory);
  } catch {
    return null;
  }
  if (entries.length === 0) return { reason: "empty", mtimeMs: info.mtimeMs };
  return info.mtimeMs < cutoff
    ? { reason: "expired", mtimeMs: info.mtimeMs }
    : null;
}










export async function runSessionHomeGc(
  options: SessionHomeGcOptions = {},
): Promise<SessionHomeGcReport> {
  const report: SessionHomeGcReport = {
    dryRun: options.dryRun ?? false,
    scanned: 0,
    kept: 0,
    deleted: [],
    freedBytes: 0,
  };
  const configuredKeepDays = getGlobalConfig().sessionArchiveRetentionDays;
  
  const keepDays =
    options.keepDays !== undefined
      ? options.keepDays
      : typeof configuredKeepDays === "number"
        ? configuredKeepDays
        : DEFAULT_KEEP_DAYS;
  if (keepDays === null) return report;

  const dataRoot = options.dataRoot ?? DATA_ROOT;
  const now = options.now ?? Date.now();
  const cutoff = now - keepDays * DAY_MS;
  const maxDeletions = options.maxDeletions ?? MAX_DELETIONS_PER_RESIDENT_PASS;
  const derivedLive = options.liveNames === undefined;
  const live = options.liveNames ?? liveSessionHomeNames();
  
  const processHome = process.env.HOME ? path.resolve(process.env.HOME) : null;

  const roots: { rootName: string; names: string[] }[] = [];
  for (const rootName of SESSION_CACHE_ROOTS) {
    const root = path.join(dataRoot, rootName);
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      roots.push({
        rootName,
        
        names: entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
      });
    } catch {
      
    }
  }
  if (derivedLive && live.size === 0 && roots.some((root) => root.names.length > 0)) {
    
    logger.warn({ dataRoot }, "session cache gc skipped: no session data available");
    return report;
  }

  for (const { rootName, names } of roots) {
    const root = path.join(dataRoot, rootName);
    for (const name of names) {
      if (report.deleted.length >= maxDeletions) break;
      report.scanned += 1;
      if (live.has(name)) {
        report.kept += 1;
        continue;
      }
      const target = path.join(root, name);
      if (processHome && path.resolve(target) === processHome) {
        report.kept += 1;
        continue;
      }
      const verdict = await collectionReason(target, cutoff);
      if (!verdict) {
        report.kept += 1;
        continue;
      }
      const bytes = options.measureBytes ? await directoryBytes(target) : undefined;
      report.deleted.push({
        root: rootName,
        name,
        path: target,
        ageDays: Math.round(((now - verdict.mtimeMs) / DAY_MS) * 10) / 10,
        reason: verdict.reason,
        bytes,
      });
      report.freedBytes += bytes ?? 0;
      if (report.dryRun) continue;
      try {
        await fs.rm(target, { recursive: true, force: true, maxRetries: 2 });
      } catch (error) {
        logger.warn({ target, error }, "session cache gc could not remove a directory");
      }
    }
  }

  if (report.deleted.length > 0) {
    logger.info(
      {
        dryRun: report.dryRun,
        scanned: report.scanned,
        kept: report.kept,
        deleted: report.deleted.length,
        freedBytes: report.freedBytes,
        sample: report.deleted.slice(0, 5).map((entry) => entry.path),
      },
      "session cache gc collected per-session directories",
    );
  }
  return report;
}

let running: Promise<SessionHomeGcReport> | null = null;





export function runSessionHomeGcInBackground(): Promise<SessionHomeGcReport> {
  if (running) return running;
  running = runSessionHomeGc()
    .catch((error) => {
      logger.warn({ error }, "session cache gc failed");
      return {
        dryRun: false,
        scanned: 0,
        kept: 0,
        deleted: [],
        freedBytes: 0,
      } satisfies SessionHomeGcReport;
    })
    .finally(() => {
      running = null;
    });
  return running;
}
