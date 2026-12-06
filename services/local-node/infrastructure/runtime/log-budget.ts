import fs from 'node:fs';
import path from 'node:path';
import { env } from './env.js';
import { formatLocalDay } from './log-retention.js';





export const LOG_TOTAL_BUDGET_MB = Math.max(64, Number(env('LOG_TOTAL_BUDGET_MB', '2048')) || 2048);
export const LOG_TOTAL_BUDGET_BYTES = LOG_TOTAL_BUDGET_MB * 1024 * 1024;


const MANAGED_FILES = [/^api-(\d{4}-\d{2}-\d{2})\.log$/, /^events-(\d{4}-\d{2}-\d{2})\.jsonl$/];

export interface ManagedLogFile {
  day: string;
  path: string;
  bytes: number;
}

export function listManagedLogFiles(logDir: string): ManagedLogFile[] {
  let names: string[];
  try {
    names = fs.readdirSync(logDir);
  } catch {
    return [];
  }
  const files: ManagedLogFile[] = [];
  for (const name of names) {
    const day = MANAGED_FILES.map((pattern) => pattern.exec(name)?.[1]).find(Boolean);
    if (!day) continue;
    const filePath = path.join(logDir, name);
    try {
      files.push({ day, path: filePath, bytes: fs.statSync(filePath).size });
    } catch {
    }
  }
  return files.sort((a, b) => a.day.localeCompare(b.day) || a.path.localeCompare(b.path));
}


export function enforceLogBudget(
  logDir: string,
  budgetBytes = LOG_TOTAL_BUDGET_BYTES,
  keepDay = formatLocalDay(new Date()),
): number {
  const files = listManagedLogFiles(logDir);
  let total = files.reduce((sum, file) => sum + file.bytes, 0);
  if (total <= budgetBytes) return 0;

  let removed = 0;
  for (const file of files) {
    if (total <= budgetBytes) break;
    if (file.day === keepDay) continue;
    try {
      fs.unlinkSync(file.path);
      total -= file.bytes;
      removed += 1;
    } catch {
    }
  }
  return removed;
}
