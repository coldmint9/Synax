import { CODE_LIMITS, type CodeLimits } from "./contracts.js";












const PRAGMA = /^\s*\/\/\s*@code-mode\b(.*)$/;
const KEYS: Record<string, keyof CodeLimits> = {
  yield_ms: "timeoutMs",
  max_output_bytes: "maxOutputBytes",
  max_calls: "maxCalls",
};

export class CodePragmaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodePragmaError";
  }
}

export interface CodeProgram {
  
  code: string;
  
  limits: Partial<CodeLimits>;
}

export function applyCodePragma(source: string): CodeProgram {
  const first = source.split(/\r?\n/, 1)[0] ?? "";
  const match = PRAGMA.exec(first);
  if (!match) return { code: source, limits: {} };
  const limits: Record<string, number> = {};
  for (const token of match[1].trim().split(/\s+/).filter(Boolean)) {
    const parts = token.split("=");
    const key = parts[0]?.trim() ?? "";
    if (!key || parts.length !== 2)
      throw new CodePragmaError(
        `Malformed pragma token "${token}"; expected key=value.`,
      );
    const field = KEYS[key];
    if (!field)
      throw new CodePragmaError(
        `Unknown pragma key "${key}"; supported: ${Object.keys(KEYS).join(", ")}.`,
      );
    const value = Number(parts[1]);
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new CodePragmaError(`Pragma ${key} must be a positive integer.`);
    limits[field] = Math.min(value, CODE_LIMITS[field]);
  }
  const rest = source.slice(first.length).replace(/^\r?\n/, "");
  return { code: rest, limits: limits as Partial<CodeLimits> };
}
