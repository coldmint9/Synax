export const MAX_FILES = 120;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_DIAGNOSTIC_BYTES = 8 * 1024;
export const MAX_MANIFEST_BYTES = 1024 * 1024;
export const MAX_SCRIPT_CHARS = 65_536;


export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 120_000;
export const DEFAULT_TIMEOUT_MS = 30_000;

export function generationTimeout(value: number = DEFAULT_TIMEOUT_MS): number {
  if (!Number.isFinite(value)) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, value));
}

export function decodeText(bytes: Uint8Array): string {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (text.includes("\0")) throw new Error("file.generate only supports UTF-8 text without NUL bytes.");
  return text;
}
