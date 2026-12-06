import { describe, expect, it } from "vitest";
import { CODE_FOLD_LIMITS, foldCode, isLongCode } from "./foldLongContent";

const lines = (count: number, prefix = "line") =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`).join("\n");

describe("foldLongContent", () => {
  it("leaves a short listing to the highlighter", () => {
    const code = lines(CODE_FOLD_LIMITS.maxLines - 1);
    expect(isLongCode(code)).toBe(false);
    expect(foldCode(code)).toEqual({
      head: code,
      hiddenLines: 0,
      hiddenChars: 0,
      folded: false,
    });
  });

  it("cuts a long listing on a line boundary and counts what it hid", () => {
    const code = lines(CODE_FOLD_LIMITS.maxLines + 5);
    const fold = foldCode(code);
    expect(fold.folded).toBe(true);
    expect(fold.head.split("\n")).toHaveLength(CODE_FOLD_LIMITS.maxLines);
    expect(fold.hiddenLines).toBe(5);
    expect(fold.hiddenChars).toBeGreaterThan(0);
    expect(code.startsWith(fold.head)).toBe(true);
  });

  it("honours the character budget without cutting a line in half", () => {
    const code = `${"a".repeat(1500)}\n${"b".repeat(1500)}\n${"c".repeat(1500)}`;
    const fold = foldCode(code, { maxLines: 200, maxChars: 4000 });
    expect(fold.folded).toBe(true);
    expect(fold.head.length).toBeLessThanOrEqual(4000);
    expect(fold.head.split("\n")).toHaveLength(2);
    expect(fold.hiddenChars).toBe(1501);
  });

  it("cuts a single over-long line instead of hiding the whole listing", () => {
    const fold = foldCode("x".repeat(300), { maxLines: 200, maxChars: 100 });
    expect(fold.folded).toBe(true);
    expect(fold.head).toBe("x".repeat(100));
    expect(fold.hiddenChars).toBe(200);
  });
});
