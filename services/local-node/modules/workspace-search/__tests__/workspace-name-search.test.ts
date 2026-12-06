import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  rankWorkspaceNames,
  scoreWorkspaceName,
  searchWorkspaceNames,
} from "../workspace-name-search.js";
import { invalidateWorkspaceFileIndex } from "../../agent-runtime/workspace-file-index.js";

const roots: string[] = [];
afterEach(() => {
  invalidateWorkspaceFileIndex();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function workspace(files: string[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "synax-name-search-"));
  roots.push(root);
  for (const file of files) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "x");
  }
  return root;
}

describe("scoreWorkspaceName", () => {
  it("ranks an exact basename above a longer one that contains the query", () => {
    const exact = scoreWorkspaceName("src/sessionAge.ts", "sessionage")!;
    const longer = scoreWorkspaceName("src/sessionAgeLabel.ts", "sessionage")!;
    expect(exact).toBeGreaterThan(longer);
  });

  it("ranks a basename match above a deep path match", () => {
    const basename = scoreWorkspaceName("session.ts", "session")!;
    const deep = scoreWorkspaceName("a/b/c/my-session-helper.ts", "session")!;
    expect(basename).toBeGreaterThan(deep);
  });

  it("matches a camelCase fragment as a subsequence", () => {
    expect(scoreWorkspaceName("client/src/sessionAge.ts", "sessAge")).not.toBeNull();
    expect(scoreWorkspaceName("client/src/other.ts", "sessAge")).toBeNull();
  });
});

describe("rankWorkspaceNames", () => {
  it("keeps a basename hit ahead of a path-only hit and is deterministic", () => {
    const ids = ["deep/a/sessionAgeHelper.ts", "src/sessionAge.ts", "src/session.ts"];
    expect(rankWorkspaceNames(ids, "sessAge")[0]).toBe("src/sessionAge.ts");
    expect(rankWorkspaceNames(ids, "sessAge")).toEqual(rankWorkspaceNames(ids, "sessAge"));
  });

  it("returns everything for an empty query", () => {
    expect(rankWorkspaceNames(["a.ts", "b.ts"], "   ")).toEqual(["a.ts", "b.ts"]);
  });
});

describe("searchWorkspaceNames", () => {
  it("finds a file by fragment and marks the scan complete", async () => {
    const root = workspace(["src/sessionAge.ts", "src/other.ts", "docs/notes.md"]);
    const result = await searchWorkspaceNames({ root, query: "sessAge", limit: 5 });
    expect(result.items.map(item => item.path)).toEqual(["src/sessionAge.ts"]);
    expect(result.items[0].absolutePath).toBe(path.join(root, "src/sessionAge.ts"));
    expect(result.truncated).toBe(false);
  });

  it("bounds work by the decision budget", async () => {
    const root = workspace(Array.from({ length: 400 }, (_, index) => `dir${index % 20}/file${index}.ts`));
    const result = await searchWorkspaceNames({ root, query: "file", limit: 5, deadlineMs: 0 });
    expect(result.items.length).toBeLessThanOrEqual(5);
    expect(result.truncated).toBe(true);
  });

  it("returns nothing for a blank query without walking the tree", async () => {
    const root = path.join(os.tmpdir(), "synax-name-search-missing");
    expect(await searchWorkspaceNames({ root, query: "   " })).toEqual({ items: [], truncated: false });
  });
});
