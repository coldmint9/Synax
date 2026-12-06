import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";















export interface StatBatchResult {
  stats: Map<string, Stats>;
  errors: Map<string, unknown>;
}

export interface StatBatchOptions {
  concurrency?: number;
  
  statFile?: (filePath: string) => Promise<Stats>;
}

export async function statMany(
  paths: readonly string[],
  options: StatBatchOptions = {},
): Promise<StatBatchResult> {
  const unique = [...new Set(paths)];
  const limit = Math.max(1, options.concurrency ?? 16);
  const stats = new Map<string, Stats>();
  const errors = new Map<string, unknown>();
  const statFile = options.statFile ?? ((filePath: string) => stat(filePath));
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < unique.length) {
      const filePath = unique[next++]!;
      try {
        stats.set(filePath, await statFile(filePath));
      } catch (error) {
        errors.set(filePath, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, unique.length) }, worker));
  return { stats, errors };
}
