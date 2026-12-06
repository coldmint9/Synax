
export const EXEC_TIMEOUT_MS = 600_000;
export const MIN_EXEC_TIMEOUT_MS = 1_000;
export const MAX_EXEC_TIMEOUT_MS = 600_000;



export const DEPENDENCY_ASSESSMENT_MS = 120_000;





export const EXEC_TIMEOUT_WINDOW_TEXT =
  `${MIN_EXEC_TIMEOUT_MS}-${MAX_EXEC_TIMEOUT_MS} ms, default ${EXEC_TIMEOUT_MS}`;



export function resolveExecTimeoutMs(
  requested: number | undefined,
  fallback: number = EXEC_TIMEOUT_MS,
): number {
  if (typeof requested !== "number" || !Number.isFinite(requested)) return fallback;
  return Math.min(Math.max(Math.trunc(requested), MIN_EXEC_TIMEOUT_MS), MAX_EXEC_TIMEOUT_MS);
}
