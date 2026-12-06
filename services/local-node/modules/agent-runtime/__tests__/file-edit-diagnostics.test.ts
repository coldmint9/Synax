import { describe, expect, it } from "vitest";
import {
  binaryDiagnostic,
  editFailureSummary,
  engineUnavailableDiagnostic,
  fileNotFoundDiagnostic,
  fileNotReadDiagnostic,
  ioDiagnostic,
  noOpDiagnostic,
  notFoundDiagnostic,
  notUniqueDiagnostic,
  oldStringEmptyDiagnostic,
  pathEscapeDiagnostic,
  staleBaselineDiagnostic,
  tooLargeDiagnostic,
} from "../tools/edit-diagnostics.js";

describe("edit diagnostics", () => {
  it("names the code, edit index and a recovery step in the summary", () => {
    const summary = editFailureSummary(notUniqueDiagnostic({
      path: "src/a.ts",
      editIndex: 1,
      occurrences: 3,
      candidateLines: [2, 8],
      source: "const a = 1;\nconst a = 1;\n",
    }));
    expect(summary).toContain("EDIT_NOT_UNIQUE");
    expect(summary).toContain("edit 2");
    expect(summary).toContain("src/a.ts");
  });

  it("does not echo old_string values", () => {
    const diagnostic = notFoundDiagnostic({
      path: "src/a.ts",
      oldString: "SECRET_OLD_VALUE",
      newString: "SECRET_NEW_VALUE",
      source: "export const a = 1;\n",
    });
    const serialized = JSON.stringify(diagnostic);
    expect(serialized).not.toContain("SECRET_OLD_VALUE");
    expect(serialized).not.toContain("SECRET_NEW_VALUE");
    expect(diagnostic.code).toBe("EDIT_NOT_FOUND");
    expect(diagnostic.recovery).toMatch(/read/i);
  });

  it("bounds the source excerpt", () => {
    const diagnostic = notFoundDiagnostic({
      path: "src/a.ts",
      oldString: "missing",
      newString: "x",
      source: "x".repeat(10_000),
    });
    expect(diagnostic.actualExcerpt!.length).toBeLessThan(400);
    expect(diagnostic.actualExcerpt).toContain("truncated");
  });

  it("caps candidate lines and keeps the occurrence count", () => {
    const diagnostic = notUniqueDiagnostic({
      path: "src/a.ts",
      occurrences: 12,
      candidateLines: Array.from({ length: 12 }, (_, index) => index + 1),
      source: "a\n".repeat(12),
    });
    expect(diagnostic.occurrences).toBe(12);
    expect(diagnostic.candidateLines).toHaveLength(8);
    expect(diagnostic.recovery).toContain("replace_all");
  });

  it.each([
    { diagnostic: oldStringEmptyDiagnostic("src/a.ts"), code: "EDIT_OLD_STRING_EMPTY" },
    { diagnostic: noOpDiagnostic("src/a.ts"), code: "EDIT_NO_OP" },
    { diagnostic: fileNotReadDiagnostic("src/a.ts"), code: "EDIT_FILE_NOT_READ" },
    { diagnostic: fileNotFoundDiagnostic("src/a.ts"), code: "EDIT_FILE_NOT_FOUND" },
    { diagnostic: staleBaselineDiagnostic("src/a.ts"), code: "EDIT_STALE_BASELINE" },
    { diagnostic: pathEscapeDiagnostic("../a.ts"), code: "EDIT_PATH_ESCAPE" },
    { diagnostic: binaryDiagnostic("src/a.bin"), code: "EDIT_BINARY_UNSUPPORTED" },
    { diagnostic: tooLargeDiagnostic("src/a.bin", 1024), code: "EDIT_TOO_LARGE" },
    { diagnostic: engineUnavailableDiagnostic("src/a.ts", "offline"), code: "EDIT_ENGINE_UNAVAILABLE" },
    { diagnostic: ioDiagnostic("src/a.ts", "EACCES"), code: "EDIT_IO_ERROR" },
  ])("$code is applied:false", ({ diagnostic, code }) => {
    expect(diagnostic.applied).toBe(false);
    expect(diagnostic.error).toBe(true);
    expect(diagnostic.code).toBe(code);
    expect(diagnostic.message.length).toBeGreaterThan(0);
  });
});
