












export const VISIBLE_RESULT_BUDGET = 8;

export function allocateVisibleCounts(
  sizes: number[],
  budget = VISIBLE_RESULT_BUDGET,
): number[] {
  const counts = sizes.map(() => 0);
  let remaining = Math.max(0, Math.floor(budget));
  let progressed = true;
  while (remaining > 0 && progressed) {
    progressed = false;
    for (let index = 0; index < sizes.length && remaining > 0; index += 1) {
      if (counts[index] >= sizes[index]) continue;
      counts[index] += 1;
      remaining -= 1;
      progressed = true;
    }
  }
  return counts;
}
