import { describe, expect, it } from "vitest";
import { applyCodePragma, CodePragmaError } from "./pragma.js";
import { CODE_LIMITS } from "./contracts.js";

describe("applyCodePragma", () => {
  it("leaves a program without a pragma untouched", () => {
    const code = "return await tools.call('file.read',{path:'a'});";
    expect(applyCodePragma(code)).toEqual({ code, limits: {} });
  });

  it("strips the first line and returns the requested ceilings", () => {
    const parsed = applyCodePragma("// @code-mode yield_ms=5000 max_output_bytes=32000\nreturn 1;");
    expect(parsed.code).toBe("return 1;");
    expect(parsed.limits).toEqual({ timeoutMs: 5000, maxOutputBytes: 32000 });
  });

  it("cannot raise a ceiling above the session limit", () => {
    const parsed = applyCodePragma("// @code-mode yield_ms=999999 max_calls=9999\nreturn 1;");
    expect(parsed.limits).toEqual({
      timeoutMs: CODE_LIMITS.timeoutMs,
      maxCalls: CODE_LIMITS.maxCalls,
    });
  });

  it("handles CRLF and leading whitespace", () => {
    const parsed = applyCodePragma("  // @code-mode yield_ms=1000\r\nreturn 2;");
    expect(parsed.code).toBe("return 2;");
    expect(parsed.limits).toEqual({ timeoutMs: 1000 });
  });

  it("rejects an unknown key", () => {
    expect(() => applyCodePragma("// @code-mode memory=1\nreturn 1;"))
      .toThrow(CodePragmaError);
    expect(() => applyCodePragma("// @code-mode memory=1\nreturn 1;"))
      .toThrow(/Unknown pragma key/);
  });

  it("rejects a malformed or non-positive value", () => {
    expect(() => applyCodePragma("// @code-mode yield_ms\nreturn 1;")).toThrow(/key=value/);
    expect(() => applyCodePragma("// @code-mode yield_ms=0\nreturn 1;")).toThrow(/positive integer/);
    expect(() => applyCodePragma("// @code-mode yield_ms=abc\nreturn 1;")).toThrow(/positive integer/);
  });
});
