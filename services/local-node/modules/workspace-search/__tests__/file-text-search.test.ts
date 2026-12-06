import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  previewLine,
  searchWorkspaceText,
} from "../file-text-search.js";

let root = "";

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "synax-file-search-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(
    path.join(root, "src/app.ts"),
    [
      "const needleOne = 1;",
      "// NEEDLE appears again",
      "const unrelated = 2;",
      "",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "README.md"),
    "This readme mentions the needle once.\n",
  );
  await writeFile(
    path.join(root, "image.png"),
    Buffer.concat([Buffer.from("needle"), Buffer.from([0, 1, 2])]),
  );
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe("searchWorkspaceText", () => {
  it("finds matches case-insensitively with a line and a preview", async () => {
    const result = await searchWorkspaceText({ root, query: "needle" });
    const paths = result.items.map((item) => item.path).sort();
    expect(paths).toEqual(["README.md", "src/app.ts", "src/app.ts"]);
    const hit = result.items.find(
      (item) => item.path === "src/app.ts" && item.line === 2,
    );
    expect(hit?.preview).toContain("NEEDLE");
    expect(hit?.absolutePath).toBe(path.join(root, "src/app.ts"));
  });

  it("keeps binary files out of the result rows", async () => {
    const result = await searchWorkspaceText({ root, query: "needle" });
    expect(result.items.some((item) => item.path === "image.png")).toBe(false);
  });

  it("stops at the requested row limit", async () => {
    const result = await searchWorkspaceText({ root, query: "needle", limit: 1 });
    expect(result.items).toHaveLength(1);
  });

  it("treats a blank query as no search instead of scanning the tree", async () => {
    await expect(
      searchWorkspaceText({ root, query: "   \n " }),
    ).resolves.toEqual({ items: [], truncated: false });
  });

  it("does nothing for a query that was already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      searchWorkspaceText({ root, query: "needle", signal: controller.signal }),
    ).resolves.toEqual({ items: [], truncated: false });
  });
});

describe("previewLine", () => {
  it("centres a long line on the match instead of hiding it behind the head", () => {
    const prefix = "x".repeat(400);
    const preview = previewLine(`${prefix}needle-tail`, 400, 120);
    expect(preview).toContain("needle-tail");
    expect(preview.startsWith("…")).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(122);
  });

  it("keeps short lines untouched apart from trimming", () => {
    expect(previewLine("  const a = 1;  \n", 2)).toBe("const a = 1;");
  });
});
