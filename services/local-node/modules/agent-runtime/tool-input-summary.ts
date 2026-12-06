









export const TOOL_SUMMARY_LIMIT = 1_000;

const TARGET_KEYS = [
  "actionTitle",
  "path",
  "file_path",
  "command",
  "query",
  "pattern",
  "url",
  "name",
  "skillId",
  "subject",
];

function targetFirst(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const args = value as Record<string, unknown>;
  const ordered: Record<string, unknown> = {};
  for (const key of TARGET_KEYS) {
    if (key in args) ordered[key] = args[key];
  }
  for (const [key, item] of Object.entries(args)) {
    if (!(key in ordered)) ordered[key] = item;
  }
  return ordered;
}

export function summarizeToolInput(value: unknown): string {
  if (typeof value === "string") return value.slice(0, TOOL_SUMMARY_LIMIT);
  try {
    return JSON.stringify(targetFirst(value)).slice(0, TOOL_SUMMARY_LIMIT);
  } catch {
    return String(value).slice(0, TOOL_SUMMARY_LIMIT);
  }
}


export const SHELL_OUTPUT_SUMMARY_LIMIT = 12_000;

function shellStreams(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const record = value as Record<string, unknown>;
  const stdout = typeof record.stdout === "string" ? record.stdout : "";
  const stderr = typeof record.stderr === "string" ? record.stderr : "";
  const output = typeof record.output === "string" ? record.output : "";
  const parts = [stdout, stderr].filter((part) => part.length > 0);
  if (parts.length > 0) {
    return parts.join(parts.some((part) => !part.endsWith("\n")) ? "\n" : "");
  }
  return output;
}


export function summarizeToolOutput(result: {
  displaySummary?: string;
  result?: unknown;
  stdout?: unknown;
  stderr?: unknown;
  output?: unknown;
}): string {
  const text = shellStreams(result) || shellStreams(result.result);
  if (text) return text.slice(0, SHELL_OUTPUT_SUMMARY_LIMIT);
  return String(result.displaySummary ?? "").slice(0, TOOL_SUMMARY_LIMIT);
}
