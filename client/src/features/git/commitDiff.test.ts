import { describe, expect, it } from "vitest";
import {
  buildCommitFileDiffs,
  parseCommitDiff,
  summarizeCommitDiff,
} from "./commitDiff";

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 const a = 1;
-const b = 2;
+const b = 3;
 const c = 3;
diff --git a/src/old.ts b/src/new.ts
similarity index 90%
rename from src/old.ts
rename to src/new.ts
diff --git a/img/logo.png b/img/logo.png
index 3333333..4444444 100644
Binary files a/img/logo.png and b/img/logo.png differ
`;

describe("commit diff parsing", () => {
  it("splits a patch per file and keeps line numbers and stats", () => {
    const files = parseCommitDiff(DIFF);
    expect(files).toHaveLength(3);

    const [changed, renamed, binary] = files;
    expect(changed.path).toBe("src/a.ts");
    expect(changed.additions).toBe(1);
    expect(changed.deletions).toBe(1);
    expect(changed.lines).toContainEqual({
      kind: "del",
      text: "const b = 2;",
      oldLine: 2,
    });
    expect(changed.lines).toContainEqual({
      kind: "add",
      text: "const b = 3;",
      newLine: 2,
    });
    expect(changed.lines).toContainEqual({
      kind: "context",
      text: "const c = 3;",
      oldLine: 3,
      newLine: 3,
    });
    expect(changed.lines.find((line) => line.kind === "hunk")).toMatchObject({
      text: "@@ -1,3 +1,3 @@",
    });

    expect(renamed).toMatchObject({
      path: "src/new.ts",
      previousPath: "src/old.ts",
      status: "R",
      additions: 0,
      deletions: 0,
    });
    expect(binary).toMatchObject({
      path: "img/logo.png",
      status: "M",
      binary: true,
      additions: 0,
      deletions: 0,
    });

    expect(summarizeCommitDiff(files)).toEqual({
      files: 3,
      additions: 1,
      deletions: 1,
      binary: 1,
    });
  });

  it("infers added and deleted files without a diff-tree file list", () => {
    const [added] = parseCommitDiff(`diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+one
+two
`);
    expect(added).toMatchObject({
      path: "new.txt",
      status: "A",
      additions: 2,
      deletions: 0,
    });
    expect(added.lines.filter((line) => line.kind === "add")).toEqual([
      { kind: "add", text: "one", newLine: 1 },
      { kind: "add", text: "two", newLine: 2 },
    ]);

    const [deleted] = parseCommitDiff(`diff --git a/old.txt b/old.txt
deleted file mode 100644
index 1111111..0000000
--- a/old.txt
+++ /dev/null
@@ -1 +0,0 @@
-gone
`);
    expect(deleted).toMatchObject({
      path: "old.txt",
      status: "D",
      additions: 0,
      deletions: 1,
    });
  });

  it("decodes quoted non-ASCII paths from Git", () => {
    const [file] = parseCommitDiff(`diff --git "a/\\346\\226\\207\\344\\273\\266.ts" "b/\\346\\226\\207\\344\\273\\266.ts"
--- "a/\\346\\226\\207\\344\\273\\266.ts"
+++ "b/\\346\\226\\207\\344\\273\\266.ts"
@@ -1 +1 @@
-old
+new
`);
    expect(file.path).toBe("文件.ts");
    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(1);
  });

  it("keeps the authoritative file order and never drops a binary or empty file", () => {
    const files = buildCommitFileDiffs(
      [
        { status: "M", path: "src/a.ts" },
        { status: "A", path: "src/added.ts" },
        { status: "R100", path: "src/new.ts", previousPath: "src/old.ts" },
      ],
      DIFF,
    );

    expect(files.map((file) => file.path)).toEqual([
      "src/a.ts",
      "src/added.ts",
      "src/new.ts",
      "img/logo.png",
    ]);
    expect(files[1]).toMatchObject({
      status: "A",
      additions: 0,
      deletions: 0,
      lines: [],
    });
    expect(files[2]).toMatchObject({
      status: "R",
      previousPath: "src/old.ts",
    });
  });

  it("returns one empty entry per known file when there is no textual patch", () => {
    const files = buildCommitFileDiffs(
      [{ status: "M", path: "src/a.ts" }],
      "",
    );
    expect(files).toEqual([
      {
        path: "src/a.ts",
        previousPath: undefined,
        status: "M",
        additions: 0,
        deletions: 0,
        binary: false,
        lines: [],
      },
    ]);
  });
});
