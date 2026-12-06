

const BASH_DISPLAY_SUMMARY = /^bash \(exit -?\d+\): /;

export function tryParseJson(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}


export function shellCommandFromInput(input: string | null | undefined): string {
  if (!input) return "";
  const parsed = tryParseJson(input);
  const record = asRecord(parsed);
  if (record) {
    if (typeof record.command === "string" && record.command.trim()) {
      return record.command;
    }
    if (Array.isArray(record.argv) && record.argv.length > 0) {
      return record.argv.map((part) => String(part)).join(" ");
    }
    if (typeof record.cmd === "string" && record.cmd.trim()) return record.cmd;
  }
  if (parsed === undefined) return input.trim();
  return "";
}

function outputFromRecord(record: Record<string, unknown>): string {
  const stdout = typeof record.stdout === "string" ? record.stdout : "";
  const stderr = typeof record.stderr === "string" ? record.stderr : "";
  const output = typeof record.output === "string" ? record.output : "";
  const preview = typeof record.preview === "string" ? record.preview : "";
  const parts = [stdout, stderr, output].filter((part) => part.length > 0);
  if (parts.length > 0) return parts.join(parts.some((part) => !part.endsWith("\n")) ? "\n" : "");
  return preview;
}

function shellOutputFromValue(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") {
    const parsed = tryParseJson(value);
    if (parsed !== undefined) return shellOutputFromValue(parsed);
    if (BASH_DISPLAY_SUMMARY.test(value)) return "";
    return value;
  }
  const record = asRecord(value);
  if (record) return outputFromRecord(record);
  return "";
}


export function shellOutputFromResult(
  outputSummary: string | null | undefined,
  outputRef?: unknown,
): string {
  const fromRef = shellOutputFromValue(outputRef);
  if (fromRef) return fromRef;
  return shellOutputFromValue(outputSummary);
}

export const SHELL_OUTPUT_MAX_LINES = 60;
export const SHELL_OUTPUT_MAX_CHARS = 12_000;

export function truncateShellOutput(text: string): {
  text: string;
  totalLines: number;
  shownLines: number;
  truncated: boolean;
} {
  if (!text) {
    return { text: "", totalLines: 0, shownLines: 0, truncated: false };
  }
  const lines = text.split("\n");
  
  const totalLines = text.endsWith("\n") ? lines.length - 1 : lines.length;
  let cut = text;
  let truncated = false;
  if (lines.length > SHELL_OUTPUT_MAX_LINES) {
    cut = lines.slice(0, SHELL_OUTPUT_MAX_LINES).join("\n");
    truncated = true;
  }
  if (cut.length > SHELL_OUTPUT_MAX_CHARS) {
    let end = SHELL_OUTPUT_MAX_CHARS;
    const unit = cut.charCodeAt(end - 1);
    if (unit >= 0xd800 && unit <= 0xdbff) end -= 1;
    cut = cut.slice(0, end);
    truncated = true;
  }
  const shownSlots = cut.split("\n");
  const shownLines = cut.endsWith("\n") ? shownSlots.length - 1 : shownSlots.length;
  return { text: cut, totalLines, shownLines, truncated };
}
