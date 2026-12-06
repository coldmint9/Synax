import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyEditsInTypeScript,
  writeBufferAtomic,
} from "../sidecar/file-edit-fallback.js";
import { FileEditError } from "../tools/edit-diagnostics.js";
import type { ExactEdit } from "../tools/edit-types.js";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function edit(oldString: string, newString: string, replaceAll = false): ExactEdit {
  return { oldString, newString, replaceAll };
}

function codeOf(error: unknown): string | undefined {
  return error instanceof FileEditError ? error.diagnostic.code : undefined;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("applyEditsInTypeScript", () => {
  it("replaces one unique occurrence and reports the count", () => {
    const result = applyEditsInTypeScript(
      "src/a.ts",
      Buffer.from("export const value = 1;\n", "utf8"),
      [edit("value = 1", "value = 2")],
    );
    expect(result.contents.toString("utf8")).toBe("export const value = 2;\n");
    expect(result.replacements).toBe(1);
  });

  it("treats replacement text literally, including $ and backslashes", () => {
    const result = applyEditsInTypeScript(
      "src/a.ts",
      Buffer.from("const s = 'old';\n", "utf8"),
      [edit("'old'", "'$1 \\\\n $&'")],
    );
    expect(result.contents.toString("utf8")).toBe("const s = '$1 \\\\n $&';\n");
  });

  it("applies MultiEdit entries in order against the accumulating text", () => {
    const result = applyEditsInTypeScript(
      "src/a.ts",
      Buffer.from("alpha\n", "utf8"),
      [edit("alpha", "beta"), edit("beta", "gamma")],
    );
    expect(result.contents.toString("utf8")).toBe("gamma\n");
    expect(result.replacements).toBe(2);
  });

  it("replace_all replaces every occurrence and reports the count", () => {
    const result = applyEditsInTypeScript(
      "src/a.ts",
      Buffer.from("a a a\n", "utf8"),
      [edit("a", "x", true)],
    );
    expect(result.contents.toString("utf8")).toBe("x x x\n");
    expect(result.replacements).toBe(3);
  });

  it("rejects an ambiguous match without replace_all", () => {
    let error: unknown;
    try {
      applyEditsInTypeScript(
        "src/a.ts",
        Buffer.from("a\nb\na\n", "utf8"),
        [edit("a", "x")],
      );
    } catch (caught) {
      error = caught;
    }
    expect(codeOf(error)).toBe("EDIT_NOT_UNIQUE");
    expect((error as FileEditError).diagnostic.occurrences).toBe(2);
    expect((error as FileEditError).diagnostic.candidateLines).toEqual([1, 3]);
  });

  it("rejects a missing old string and a no-op edit", () => {
    expect(() => applyEditsInTypeScript(
      "src/a.ts", Buffer.from("a\n", "utf8"), [edit("missing", "x")],
    )).toThrow(/not found/i);
    let error: unknown;
    try {
      applyEditsInTypeScript("src/a.ts", Buffer.from("a\n", "utf8"), [edit("a", "a")]);
    } catch (caught) {
      error = caught;
    }
    expect(codeOf(error)).toBe("EDIT_NO_OP");
  });

  it("rejects an empty old_string", () => {
    let error: unknown;
    try {
      applyEditsInTypeScript("src/a.ts", Buffer.from("a\n", "utf8"), [edit("", "x")]);
    } catch (caught) {
      error = caught;
    }
    expect(codeOf(error)).toBe("EDIT_OLD_STRING_EMPTY");
  });

  it("preserves CRLF", () => {
    const result = applyEditsInTypeScript(
      "src/a.ts",
      Buffer.from("one\r\ntwo\r\n", "utf8"),
      [edit("one", "ONE")],
    );
    expect(result.contents.toString("utf8")).toBe("ONE\r\ntwo\r\n");
  });

  it("preserves a UTF-8 BOM", () => {
    const original = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("one\n", "utf8"),
    ]);
    const result = applyEditsInTypeScript("src/a.ts", original, [edit("one", "ONE")]);
    expect([...result.contents.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(result.contents.subarray(3).toString("utf8")).toBe("ONE\n");
  });

  it("keeps a missing final newline missing", () => {
    const result = applyEditsInTypeScript(
      "src/a.ts",
      Buffer.from("one", "utf8"),
      [edit("one", "ONE")],
    );
    expect(result.contents.toString("utf8")).toBe("ONE");
  });

  it("handles Chinese and emoji in old_string", () => {
    const result = applyEditsInTypeScript(
      "src/a.ts",
      Buffer.from("const 标题 = '你好🙂';\n", "utf8"),
      [edit("你好🙂", "再见🙂")],
    );
    expect(result.contents.toString("utf8")).toBe("const 标题 = '再见🙂';\n");
  });

  it("rejects binary input", () => {
    let error: unknown;
    try {
      applyEditsInTypeScript("src/a.bin", Buffer.from([0xff, 0xfe, 0x00]), [edit("a", "b")]);
    } catch (caught) {
      error = caught;
    }
    expect(codeOf(error)).toBe("EDIT_BINARY_UNSUPPORTED");
  });
});

describe("writeBufferAtomic", () => {
  it("replaces the file and preserves its mode without leaving a temp file", () => {
    const dir = tempDir("Synax-edit-atomic-");
    const target = path.join(dir, "a.ts");
    fs.writeFileSync(target, "old\n");
    fs.chmodSync(target, 0o755);

    writeBufferAtomic(target, Buffer.from("new\n", "utf8"), fs.statSync(target).mode);

    expect(fs.readFileSync(target, "utf8")).toBe("new\n");
    expect(fs.statSync(target).mode & 0o777).toBe(0o755);
    expect(fs.readdirSync(dir)).toEqual(["a.ts"]);
  });
});
