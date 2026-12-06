import { expect, it } from "vitest";
import {
  beginProgress, createProgressReporter, generatingProgress, progressPercent, readingProgress,
  COMMITTING_PROGRESS, FINALIZING_PROGRESS,
} from "../context-compaction-progress.js";

it("keeps the whole run inside one ordered, bounded scale", () => {
  expect(beginProgress()).toBeLessThan(readingProgress(1));
  expect(readingProgress(1)).toBeLessThan(readingProgress(10));
  expect(readingProgress(10)).toBeLessThan(generatingProgress(0, 500));
  expect(generatingProgress(0, 500)).toBeLessThan(FINALIZING_PROGRESS);
  expect(FINALIZING_PROGRESS).toBeLessThan(COMMITTING_PROGRESS);
  expect(COMMITTING_PROGRESS).toBeLessThan(100);
});

it("lets reading creep without claiming a share of an unknown source", () => {
  expect(readingProgress(0)).toBe(3);
  expect(readingProgress(1)).toBeCloseTo(8.88, 2);
  expect(readingProgress(100)).toBeCloseTo(24, 2);
  expect(readingProgress(Number.NaN)).toBe(3);
  for (let pages = 1; pages < 40; pages++)
    expect(readingProgress(pages + 1)).toBeGreaterThanOrEqual(readingProgress(pages));
});

it("treats the declared summary budget as the speculative total", () => {
  expect(generatingProgress(0, 500)).toBe(24);
  expect(generatingProgress(250, 500)).toBe(57);
  expect(generatingProgress(500, 500)).toBe(90);
  expect(generatingProgress(5_000, 500)).toBe(90);
  expect(generatingProgress(120, 0)).toBe(90);
  expect(generatingProgress(Number.NaN, 500)).toBe(24);
});

it("never shows a complete run before the checkpoint is durable", () => {
  expect(progressPercent(-5)).toBe(0);
  expect(progressPercent(42.4)).toBe(42);
  expect(progressPercent(99.6)).toBe(99);
  expect(progressPercent(100)).toBe(99);
  expect(progressPercent(Number.POSITIVE_INFINITY)).toBe(0);
});

it("delivers monotonic, rate-limited percentages", () => {
  let clock = 0;
  const seen: number[] = [];
  const report = createProgressReporter(percent => seen.push(percent), () => clock, 150);
  report(9);
  report(10);
  clock = 40;
  report(11);
  report(12);
  clock = 260;
  report(13);
  report(8);
  report(24);
  report(24);
  expect(seen).toEqual([9, 11, 13, 24]);
});
