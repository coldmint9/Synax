import { describe, expect, it } from "vitest";
import type { CommitFileDiff } from "./commitDiff";
import {
  DIFF_EMPTY_HEIGHT,
  DIFF_FILE_GAP,
  DIFF_FILE_HEAD_HEIGHT,
  DIFF_LINE_HEIGHT,
  buildDiffVirtualModel,
} from "./diffVirtualModel";

function file(path: string, additions: number): CommitFileDiff {
  return {
    path,
    status: "M",
    additions,
    deletions: 0,
    binary: false,
    lines: Array.from({ length: additions }, (_, index) => ({
      kind: "add" as const,
      text: `line-${index}`,
      newLine: index + 1,
    })),
  };
}

function binary(path: string): CommitFileDiff {
  return {
    path,
    status: "M",
    additions: 0,
    deletions: 0,
    binary: true,
    lines: [],
  };
}

describe("diff virtual model", () => {
  it("maps a large file to a compact window without a row per line", () => {
    const model = buildDiffVirtualModel([file("big.ts", 8000)], new Set(), { headers: true });
    expect(model.count).toBe(8001);
    expect(model.totalHeight).toBe(
      DIFF_FILE_HEAD_HEIGHT + 8000 * DIFF_LINE_HEIGHT + DIFF_FILE_GAP,
    );
    expect(model.rowAt(0)).toMatchObject({ kind: "file", path: "big.ts" });
    expect(model.rowAt(1)).toMatchObject({ kind: "line", line: { text: "line-0" } });
    expect(model.rowAt(8000)).toMatchObject({ kind: "line", line: { text: "line-7999" } });
    expect(model.indexOfOffset(DIFF_FILE_HEAD_HEIGHT + 4000 * DIFF_LINE_HEIGHT)).toBe(4001);
    expect(model.offsetOf(4001)).toBe(DIFF_FILE_HEAD_HEIGHT + 4000 * DIFF_LINE_HEIGHT);
  });

  it("collapses a file to its header and keeps later files reachable", () => {
    const model = buildDiffVirtualModel(
      [file("a.ts", 20), file("b.ts", 3)],
      new Set(["a.ts"]),
      { headers: true },
    );
    expect(model.count).toBe(5);
    expect(model.rowAt(0)).toMatchObject({ kind: "file", path: "a.ts" });
    expect(model.rowAt(1)).toMatchObject({ kind: "file", path: "b.ts" });
    expect(model.heightOf(0)).toBe(DIFF_FILE_HEAD_HEIGHT);
    expect(model.rowStartOfPath("b.ts")).toBe(1);
  });

  it("keeps binary placeholders at a fixed empty height", () => {
    const model = buildDiffVirtualModel([binary("logo.png")], new Set(), { headers: true });
    expect(model.count).toBe(2);
    expect(model.rowAt(1)).toMatchObject({
      kind: "empty",
      message: "二进制文件，没有可显示的文本差异",
    });
    expect(model.heightOf(1)).toBe(DIFF_EMPTY_HEIGHT + DIFF_FILE_GAP);
  });

  it("omits file headers when showing a single file in the dialog", () => {
    const model = buildDiffVirtualModel([file("only.ts", 10)], new Set(), { headers: false });
    expect(model.count).toBe(10);
    expect(model.rowAt(0)).toMatchObject({ kind: "line", line: { text: "line-0" } });
    expect(model.totalHeight).toBe(10 * DIFF_LINE_HEIGHT + DIFF_FILE_GAP);
  });
});
