import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";












export interface AtomicJsonWriteOptions {
  preserveBackup?: boolean;
}

export function backupPathOf(filePath: string): string {
  return `${filePath}.bak`;
}

export function isValidJsonFile(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    JSON.parse(fs.readFileSync(filePath, "utf8"));
    return true;
  } catch {
    return false;
  }
}

function stage(filePath: string, data: unknown): string {
  
  const text = JSON.stringify(data, null, 2);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temporary, "wx");
  try {
    fs.writeFileSync(fd, text, "utf8");
    fs.fsyncSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    removeQuietly(temporary);
    throw error;
  }
  fs.closeSync(fd);
  return temporary;
}

function syncDirectory(directory: string): void {
  if (process.platform === "win32") return;
  try {
    const fd = fs.openSync(directory, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch {
  }
}

function removeQuietly(file: string): void {
  try { fs.rmSync(file, { force: true }); } catch {  }
}






export function writeJsonFilesAtomic(
  entries: ReadonlyArray<{ filePath: string; data: unknown }>,
  options?: AtomicJsonWriteOptions,
): void {
  const preserveBackup = options?.preserveBackup !== false;
  const staged: Array<{ filePath: string; temporary: string }> = [];
  try {
    for (const entry of entries)
      staged.push({ filePath: entry.filePath, temporary: stage(entry.filePath, entry.data) });
    if (preserveBackup)
      for (const { filePath } of staged)
        if (isValidJsonFile(filePath)) fs.copyFileSync(filePath, backupPathOf(filePath));
    for (const { filePath, temporary } of staged) fs.renameSync(temporary, filePath);
  } catch (error) {
    for (const { temporary } of staged) removeQuietly(temporary);
    throw error;
  }
  for (const directory of new Set(staged.map(({ filePath }) => path.dirname(filePath))))
    syncDirectory(directory);
}

export function writeJsonFileAtomic(
  filePath: string,
  data: unknown,
  options?: AtomicJsonWriteOptions,
): void {
  writeJsonFilesAtomic([{ filePath, data }], options);
}
