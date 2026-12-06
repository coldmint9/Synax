import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushDiagnosticLogs } from '../buffered-log-writer.js';
import { resolveLogDir } from '../log-file-store.js';
import { searchDailyLogLines } from '../log-search.js';

const SESSION = 'sess-9f1c-4d2a';

function daily(name: string): string {
  return path.join(resolveLogDir(), name);
}

function writeDailyLog(day: string, lines: readonly string[]): void {
  fs.writeFileSync(daily(`api-${day}.log`), `${lines.join('\n')}\n`, 'utf8');
}

function removeLogFiles(): void {
  for (const name of fs.readdirSync(resolveLogDir())) {
    if (/^(api-\d{4}-\d{2}-\d{2}\.log|events-\d{4}-\d{2}-\d{2}\.jsonl|runtime\..*\.jsonl)$/.test(name)) {
      fs.unlinkSync(daily(name));
    }
  }
}

describe('searchDailyLogLines', () => {
  beforeEach(async () => {
    await flushDiagnosticLogs();
    removeLogFiles();
  });

  afterEach(async () => {
    await flushDiagnosticLogs();
    removeLogFiles();
  });

  it('returns only the lines that mention the needle', async () => {
    writeDailyLog('2026-11-05', [
      `2026-11-05T10:00:00.000+08:00 INFO child started {"sessionId":"${SESSION}"}`,
      '2026-11-05T10:00:01.000+08:00 ERROR unrelated session failed {"sessionId":"other"}',
      `2026-11-05T10:00:02.000+08:00 ERROR model call failed {"sessionId":"${SESSION}"}`,
    ]);

    const hits = await searchDailyLogLines({ needle: SESSION });

    expect(hits.map(hit => hit.line)).toEqual([
      `2026-11-05T10:00:00.000+08:00 INFO child started {"sessionId":"${SESSION}"}`,
      `2026-11-05T10:00:02.000+08:00 ERROR model call failed {"sessionId":"${SESSION}"}`,
    ]);
    expect(hits.every(hit => hit.file === 'api-2026-11-05.log')).toBe(true);
  });

  it('keeps the most recent hits when the file holds more than the window', async () => {
    writeDailyLog('2026-11-05', Array.from({ length: 8 }, (_, index) =>
      `2026-11-05T10:00:0${index}.000+08:00 ERROR step ${index} {"sessionId":"${SESSION}"}`));

    const hits = await searchDailyLogLines({ needle: SESSION, maxLines: 3 });

    expect(hits.map(hit => hit.line)).toEqual([
      `2026-11-05T10:00:05.000+08:00 ERROR step 5 {"sessionId":"${SESSION}"}`,
      `2026-11-05T10:00:06.000+08:00 ERROR step 6 {"sessionId":"${SESSION}"}`,
      `2026-11-05T10:00:07.000+08:00 ERROR step 7 {"sessionId":"${SESSION}"}`,
    ]);
  });

  it('counts only accepted lines, so a chatty session cannot crowd out the failures', async () => {
    writeDailyLog('2026-11-05', [
      ...Array.from({ length: 30 }, (_, index) =>
        `2026-11-05T10:00:00.000+08:00 INFO tool timing ${index} {"sessionId":"${SESSION}"}`),
      `2026-11-05T10:00:01.000+08:00 ERROR model call failed {"sessionId":"${SESSION}"}`,
      `2026-11-05T10:00:02.000+08:00 WARN permission timed out {"sessionId":"${SESSION}"}`,
    ]);

    const hits = await searchDailyLogLines({
      needle: SESSION,
      accept: line => /\s(?:WARN|ERROR|FATAL)\s/.test(line),
      maxLines: 2,
    });

    expect(hits.map(hit => hit.line)).toEqual([
      `2026-11-05T10:00:01.000+08:00 ERROR model call failed {"sessionId":"${SESSION}"}`,
      `2026-11-05T10:00:02.000+08:00 WARN permission timed out {"sessionId":"${SESSION}"}`,
    ]);
  });

  it('walks the daily files from older to newer days', async () => {
    writeDailyLog('2026-11-04', [`2026-11-04T09:00:00.000+08:00 ERROR old {"sessionId":"${SESSION}"}`]);
    writeDailyLog('2026-11-05', [`2026-11-05T09:00:00.000+08:00 ERROR new {"sessionId":"${SESSION}"}`]);

    const hits = await searchDailyLogLines({ needle: SESSION });

    expect(hits.map(hit => hit.file)).toEqual(['api-2026-11-04.log', 'api-2026-11-05.log']);
  });

  it('ignores the structured stores so one session failure is not sent three times', async () => {
    fs.writeFileSync(
      daily('events-2026-11-05.jsonl'),
      `${JSON.stringify({ level: 'error', message: 'duplicate', context: { sessionId: SESSION } })}\n`,
      'utf8',
    );

    await expect(searchDailyLogLines({ needle: SESSION })).resolves.toEqual([]);
  });

  it('returns nothing for an empty needle or an unknown session', async () => {
    await expect(searchDailyLogLines({ needle: '   ' })).resolves.toEqual([]);
    await expect(searchDailyLogLines({ needle: 'never-logged-session' })).resolves.toEqual([]);
  });
});
