






const ISO_DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;


export function isIsoDay(value: string | null | undefined): value is string {
  const match = value ? ISO_DAY_PATTERN.exec(value) : null;
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export function toIsoDay(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function fromIsoDay(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function todayIsoDay(now: Date = new Date()): string {
  return toIsoDay(now);
}

export function addIsoDays(value: string, days: number): string {
  const date = fromIsoDay(value);
  date.setDate(date.getDate() + days);
  return toIsoDay(date);
}

export function startOfMonthIso(value: string): string {
  const date = fromIsoDay(value);
  return toIsoDay(new Date(date.getFullYear(), date.getMonth(), 1));
}


export function addIsoMonths(value: string, months: number): string {
  const date = fromIsoDay(value);
  const shifted = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = new Date(shifted.getFullYear(), shifted.getMonth() + 1, 0).getDate();
  return toIsoDay(new Date(shifted.getFullYear(), shifted.getMonth(), Math.min(date.getDate(), lastDay)));
}


export function monthGrid(value: string, weeks = 6): string[] {
  const first = fromIsoDay(startOfMonthIso(value));
  const lead = (first.getDay() + 6) % 7;
  const days: string[] = [];
  for (let index = 0; index < weeks * 7; index += 1) {
    days.push(toIsoDay(new Date(first.getFullYear(), first.getMonth(), 1 - lead + index)));
  }
  return days;
}


export function weekdayIndex(value: string): number {
  return (fromIsoDay(value).getDay() + 6) % 7;
}

export function monthLabel(value: string): string {
  const date = fromIsoDay(value);
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`;
}

export function dayLabel(value: string): string {
  const date = fromIsoDay(value);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}
