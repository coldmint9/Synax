







export function requestedLimit(
  requested: number | undefined,
  fallback: number,
  cap: number,
): number {
  const value =
    requested !== undefined && Number.isFinite(requested)
      ? Math.trunc(requested)
      : fallback;
  
  return Math.min(Math.max(value, 1), cap);
}
