











import fs from "node:fs/promises";
import path from "node:path";
import { assertInsideV3 } from "../data-root.js";
import { IMPORTED_MARKER, isSkipped, type MigrationUnit } from "./plan.js";

export interface CopyOutcome {
  
  written: number;
  
  present: number;
  
  skipped: boolean;
}

async function statOrNull(target: string) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}


async function removeStale(target: string): Promise<void> {
  await fs.rm(target, { recursive: true, force: true });
}

async function copyTree(
  source: string,
  target: string,
  relative: string,
  written: { bytes: number },
): Promise<void> {
  const entries = await fs.readdir(source, { withFileTypes: true });
  await fs.mkdir(target, { recursive: true });
  for (const entry of entries) {
    const child = `${relative}/${entry.name}`;
    if (isSkipped(child)) continue;
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    const stats = await fs.lstat(from);
    if (stats.isSymbolicLink()) {
      
      await fs.symlink(await fs.readlink(from), to).catch(async (error) => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
      continue;
    }
    if (stats.isDirectory()) {
      await copyTree(from, to, child, written);
      continue;
    }
    if (!stats.isFile()) continue;
    await fs.copyFile(from, to);
    written.bytes += stats.size;
  }
}

export interface CopyOptions {
  



  replaceExisting?: boolean;
}





export async function copyUnit(
  unit: MigrationUnit,
  roots: { from: string; to: string },
  options: CopyOptions = {},
): Promise<CopyOutcome> {
  const source = path.join(roots.from, unit.relative);
  const target = assertInsideV3(roots.to, path.join(roots.to, unit.relative));
  const existing = await statOrNull(target);
  const replace = options.replaceExisting === true;

  if (unit.kind === "file") {
    if (existing && !replace) {
      return { written: 0, present: unit.bytes, skipped: true };
    }
    const temporary = `${target}.migrating-${process.pid}`;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await removeStale(temporary);
    await fs.copyFile(source, temporary);
    await fs.rename(temporary, target);
    return { written: unit.bytes, present: unit.bytes, skipped: false };
  }

  
  if (existing && !replace) {
    
    return { written: 0, present: unit.bytes, skipped: true };
  }
  const temporary = `${target}.migrating-${process.pid}`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await removeStale(temporary);
  if (existing) await removeStale(target);
  const written = { bytes: 0 };
  await copyTree(source, temporary, unit.relative, written);
  await fs.writeFile(path.join(temporary, IMPORTED_MARKER), "v2\n", "utf8");
  await fs.rename(temporary, target);
  return { written: written.bytes, present: unit.bytes, skipped: false };
}

export interface VerifyOutcome {
  
  mismatches: string[];
  missing: number;
  
  conflicts: number;
  bytes: number;
}

const MAX_REPORTED_MISMATCHES = 5;

async function verifyTree(
  source: string,
  target: string,
  relative: string,
  outcome: VerifyOutcome,
  strict: boolean,
): Promise<void> {
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const child = `${relative}/${entry.name}`;
    if (isSkipped(child)) continue;
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    const stats = await fs.lstat(from);
    if (stats.isDirectory()) {
      await verifyTree(from, to, child, outcome, strict);
      continue;
    }
    const copied = await statOrNull(to);
    if (!copied || !copied.isFile()) {
      outcome.missing += 1;
      if (outcome.mismatches.length < MAX_REPORTED_MISMATCHES) {
        outcome.mismatches.push(child);
      }
      continue;
    }
    outcome.bytes += copied.size;
    if (!stats.isSymbolicLink() && copied.size !== stats.size) {
      
      if (strict) {
        outcome.missing += 1;
        if (outcome.mismatches.length < MAX_REPORTED_MISMATCHES) {
          outcome.mismatches.push(child);
        }
      } else {
        outcome.conflicts += 1;
      }
    }
  }
}

export interface VerifyOptions {
  




  strict?: boolean;
}





export async function verifyUnit(
  unit: MigrationUnit,
  roots: { from: string; to: string },
  options: VerifyOptions = {},
): Promise<VerifyOutcome> {
  const strict = options.strict === true;
  const outcome: VerifyOutcome = { mismatches: [], missing: 0, conflicts: 0, bytes: 0 };
  const source = path.join(roots.from, unit.relative);
  const target = path.join(roots.to, unit.relative);
  if (unit.kind === "session") {
    
    const directory = await statOrNull(target);
    if (!directory?.isDirectory()) {
      return { ...outcome, missing: 1, mismatches: [unit.relative] };
    }
    if (strict && !(await statOrNull(path.join(target, IMPORTED_MARKER)))) {
      return { ...outcome, missing: 1, mismatches: [unit.relative] };
    }
  }
  const stats = await statOrNull(source);
  if (!stats) return { ...outcome, missing: 1, mismatches: [unit.relative] };
  if (stats.isDirectory()) {
    await verifyTree(source, target, unit.relative, outcome, strict);
    return outcome;
  }
  const copied = await statOrNull(target);
  if (!copied?.isFile()) return { ...outcome, missing: 1, mismatches: [unit.relative] };
  if (strict && copied.size !== unit.bytes) {
    return { ...outcome, missing: 1, mismatches: [unit.relative], bytes: copied.size };
  }
  return { ...outcome, bytes: copied.size };
}
