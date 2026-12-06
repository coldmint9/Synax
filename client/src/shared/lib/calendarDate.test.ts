import { describe, expect, it } from 'vitest';
import {
  addIsoDays,
  addIsoMonths,
  dayLabel,
  isIsoDay,
  monthGrid,
  monthLabel,
  startOfMonthIso,
  todayIsoDay,
  weekdayIndex,
} from './calendarDate';

describe('calendar dates', () => {
  it('keeps the local calendar day instead of the UTC day', () => {
    
    expect(todayIsoDay(new Date(2026, 10, 7, 0, 30))).toBe('2026-11-07');
    expect(todayIsoDay(new Date(2026, 10, 7, 23, 30))).toBe('2026-11-07');
  });

  it('rejects strings that are not real calendar days', () => {
    expect(isIsoDay('2026-11-07')).toBe(true);
    expect(isIsoDay('2026-02-30')).toBe(false);
    expect(isIsoDay('2026-1-7')).toBe(false);
    expect(isIsoDay('')).toBe(false);
    expect(isIsoDay(null)).toBe(false);
  });

  it('moves days across month and year boundaries', () => {
    expect(addIsoDays('2026-11-07', 7)).toBe('2026-11-14');
    expect(addIsoDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addIsoDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('clamps the day number when the target month is shorter', () => {
    expect(addIsoMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addIsoMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addIsoMonths('2026-03-31', -1)).toBe('2026-02-28');
  });

  it('builds a fixed six-week grid that starts on Monday', () => {
    const days = monthGrid('2026-11-15');
    expect(days).toHaveLength(42);
    expect(days[0]).toBe('2026-10-26');
    expect(weekdayIndex(days[0])).toBe(0);
    expect(days[6]).toBe('2026-11-01');
    expect(days[41]).toBe('2026-12-06');
  });

  it('labels the month and the day', () => {
    expect(startOfMonthIso('2026-11-07')).toBe('2026-11-01');
    expect(monthLabel('2026-11-07')).toBe('2026 年 11 月');
    expect(dayLabel('2026-11-07')).toBe('2026年11月7日');
  });
});
