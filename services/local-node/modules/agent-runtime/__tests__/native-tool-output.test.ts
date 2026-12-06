import { expect, it } from "vitest";
import { NATIVE_TOOL_OUTPUT_CHARS, projectNativeToolOutput } from "../backends/native-tool-output.js";

it("bounds large results and provides an exact history reference", () => {
  const raw = "x".repeat(NATIVE_TOOL_OUTPUT_CHARS - 1) + "🦀" + "tail".repeat(20_000);
  const result = projectNativeToolOutput(raw, "bash", "tc", "msg") as { preview: string; resultRef: unknown };
  expect(result.preview.length).toBeLessThanOrEqual(NATIVE_TOOL_OUTPUT_CHARS);
  expect(result.preview.isWellFormed()).toBe(true);
  expect(result.resultRef).toEqual({ kind: "message", id: "msg" });
  expect(JSON.stringify(result).length).toBeLessThan(NATIVE_TOOL_OUTPUT_CHARS + 500);
  expect(raw).toContain("tail".repeat(20_000));
});

it("preserves small JSON and native media", () => {
  for (const raw of [{ status: "ok" }, { type: "image", data: "a".repeat(50_000) }])
    expect(projectNativeToolOutput(raw, "file.read", "tc", "msg")).toBe(raw);
});

it.each(["skill.load", "context.read", "code.result"])("keeps the %s instruction/pagination contract", tool => {
  const raw = { text: "x".repeat(50_000), nextOffset: 6000 };
  expect(projectNativeToolOutput(raw, tool, "tc", "msg")).toBe(raw);
});

it("reuses code result references instead of copying nested traces", () => {
  const raw = { status: "completed", value: "x".repeat(100_000), trace: ["trace".repeat(20_000)] };
  const result = projectNativeToolOutput(raw, "code.run", "tc", "msg");
  expect(result).toMatchObject({ delivery: "stored", resultRef: { executionId: "tc" } });
  expect(JSON.stringify(result).length).toBeLessThan(2000);
});
