import { projectCodeResult } from "../code-mode/results.js";
import { hasContextAttachment } from "../context-media.js";

export const NATIVE_TOOL_OUTPUT_CHARS = 16_384;




export function projectNativeToolOutput(raw: unknown, toolId: string, executionId: string, messageId: string): unknown {
  if (["skill.load", "context.read", "code.result"].includes(toolId) || hasContextAttachment(raw)) return raw;
  const value = ["code.run", "agent.execute"].includes(toolId) && raw && typeof raw === "object" && !Array.isArray(raw)
    ? projectCodeResult(raw as Record<string, unknown>, executionId) : raw;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text || text.length <= NATIVE_TOOL_OUTPUT_CHARS) return value;
  let end = NATIVE_TOOL_OUTPUT_CHARS;
  if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return {
    truncated: true,
    preview: text.slice(0, end),
    resultRef: { kind: "message", id: messageId },
    nextAction: `Read omitted output with context.read(${JSON.stringify({ kind: "message", id: messageId, offset: 0, limit: 6000 })}); follow nextOffset. Do not rerun the operation to recover its output.`,
  };
}
