import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { flushDiagnosticLogs } from './buffered-log-writer.js';
import { resolveLogDir } from './log-file-store.js';













export const LOG_SEARCH_MAX_FILES = 4;
export const LOG_SEARCH_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const LOG_SEARCH_MAX_LINES = 500;
export const LOG_SEARCH_DEFAULT_LINES = 200;

const DAILY_LOG_NAME = /^api-(\d{4}-\d{2}-\d{2})\.log$/;

export interface LogSearchInput {
  needle: string;
  
  accept?: (line: string) => boolean;
  maxLines?: number;
}

export interface LogSearchHit {
  file: string;
  line: string;
}


async function* readLines(file: string): AsyncGenerator<string> {
  let start = 0;
  try {
    const { size } = fs.statSync(file);
    if (size > LOG_SEARCH_MAX_FILE_BYTES) start = size - LOG_SEARCH_MAX_FILE_BYTES;
  } catch {
    return;
  }
  const stream = fs.createReadStream(file, { encoding: 'utf8', start });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let first = true;
  try {
    for await (const line of lines) {
      if (first) {
        first = false;
        if (start > 0) continue;
      }
      yield line;
    }
  } finally {
    lines.close();
    stream.destroy();
  }
}

function recentDailyLogFiles(): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(resolveLogDir());
  } catch {
    return [];
  }
  return names
    .map(name => DAILY_LOG_NAME.exec(name))
    .filter((match): match is RegExpExecArray => match !== null)
    .sort((left, right) => left[1].localeCompare(right[1]))
    .slice(-LOG_SEARCH_MAX_FILES)
    .map(match => match[0]);
}


export async function searchDailyLogLines(input: LogSearchInput): Promise<LogSearchHit[]> {
  const needle = input.needle.trim();
  if (!needle) return [];
  const maxLines = Math.min(
    LOG_SEARCH_MAX_LINES,
    Math.max(1, Math.trunc(input.maxLines ?? LOG_SEARCH_DEFAULT_LINES)),
  );
  await flushDiagnosticLogs();
  const logDir = resolveLogDir();
  const hits: LogSearchHit[] = [];
  for (const file of recentDailyLogFiles()) {
    for await (const line of readLines(path.join(logDir, file))) {
      if (!line.includes(needle)) continue;
      if (input.accept && !input.accept(line)) continue;
      hits.push({ file, line });
      if (hits.length > maxLines) hits.shift();
    }
  }
  return hits;
}
