import {
  MAX_EXEC_TIMEOUT_MS,
  MIN_EXEC_TIMEOUT_MS,
  resolveExecTimeoutMs,
} from "../tools/command-timeout.js";


export const MAX_CODE_CHARS = 100_000;
export const DEFAULT_TIMEOUT_MS = 120_000;

export const MAX_STREAM_BYTES = 64_000;

export const SANDBOX_DIRECTORY = "python-sandbox";

export { MAX_EXEC_TIMEOUT_MS, MIN_EXEC_TIMEOUT_MS };


export function pythonRunTimeout(value?: number): number {
  return resolveExecTimeoutMs(value, DEFAULT_TIMEOUT_MS);
}
