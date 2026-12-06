import type { InactiveArchiveCandidate } from "../../adapters/transport/agentRuntime";


export const ARCHIVE_RANGE_PRESETS = [3, 7, 30] as const;

export interface ArchiveDateRange {
  
  from: string;
  
  to: string;
}

export const EMPTY_ARCHIVE_RANGE: ArchiveDateRange = { from: "", to: "" };


export function toDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}


export function presetArchiveRange(days: number, now = new Date()): ArchiveDateRange {
  return { from: "", to: toDateKey(addDays(now, -days)) };
}

export function isPresetArchiveRange(
  range: ArchiveDateRange,
  days: number,
  now = new Date(),
): boolean {
  const preset = presetArchiveRange(days, now);
  return range.from === preset.from && range.to === preset.to;
}

function parseDateKey(key: string, edge: "start" | "end"): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const value =
    edge === "start"
      ? new Date(year, month - 1, day, 0, 0, 0, 0)
      : new Date(year, month - 1, day + 1, 0, 0, 0, 0);
  return value.getTime();
}


export function archiveRangeBounds(range: ArchiveDateRange): {
  after?: string;
  before?: string;
} {
  const after = parseDateKey(range.from, "start");
  const before = parseDateKey(range.to, "end");
  return {
    ...(after === null ? {} : { after: new Date(after).toISOString() }),
    ...(before === null ? {} : { before: new Date(before).toISOString() }),
  };
}

export function isActivityInArchiveRange(
  activityAt: string,
  range: ArchiveDateRange,
): boolean {
  const activity = Date.parse(activityAt);
  if (!Number.isFinite(activity)) return false;
  const after = parseDateKey(range.from, "start");
  const before = parseDateKey(range.to, "end");
  if (after !== null && activity < after) return false;
  if (before !== null && activity >= before) return false;
  return true;
}






export function filterArchiveCandidates(
  candidates: readonly InactiveArchiveCandidate[],
  filter: {
    range: ArchiveDateRange;
    query: string;
    titleOf: (candidate: InactiveArchiveCandidate) => string;
  },
): InactiveArchiveCandidate[] {
  const needle = filter.query.trim().toLocaleLowerCase();
  return candidates.filter((candidate) => {
    if (!isActivityInArchiveRange(candidate.lastActivityAt, filter.range)) return false;
    if (!needle) return true;
    return filter.titleOf(candidate).toLocaleLowerCase().includes(needle);
  });
}
