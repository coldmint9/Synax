




const BEGIN = 2;
const READING_START = 3;
const READING_END = 24;
const GENERATING_START = 24;
const GENERATING_END = 90;


export const FINALIZING_PROGRESS = 92;

export const COMMITTING_PROGRESS = 96;

export function beginProgress(): number {
  return BEGIN;
}



export function readingProgress(pages: number): number {
  if (!Number.isFinite(pages) || pages <= 0) return READING_START;
  return READING_START + (READING_END - READING_START) * (1 - 0.72 ** pages);
}


export function generatingProgress(tokens: number, expected: number): number {
  if (!Number.isFinite(expected) || expected <= 0) return GENERATING_END;
  const ratio = Number.isFinite(tokens) && tokens > 0 ? tokens / expected : 0;
  return GENERATING_START + (GENERATING_END - GENERATING_START) * Math.min(1, ratio);
}


export function progressPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(99, Math.round(value)));
}



export function createProgressReporter(
  emit: (percent: number) => void,
  now: () => number = Date.now,
  intervalMs = 150,
): (value: number) => void {
  let last = -1;
  let lastAt = 0;
  return value => {
    const percent = progressPercent(value);
    if (percent <= last) return;
    const at = now();
    if (last >= 0 && at - lastAt < intervalMs && percent - last < 2) return;
    last = percent;
    lastAt = at;
    emit(percent);
  };
}
