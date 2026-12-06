import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileGlobTool } from "../tools/file-glob.js";
import { clearSessionWorkspaceRoot, setSessionWorkspaceRoot } from "../tools/workspace.js";

const sessionIds: string[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const sessionId of sessionIds.splice(0)) clearSessionWorkspaceRoot(sessionId);
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function workspace(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  const sessionId = `ars_glob_truncation_${sessionIds.length}`;
  sessionIds.push(sessionId);
  setSessionWorkspaceRoot(sessionId, dir);
  return { sessionId, dir };
}

describe("fileGlobTool truncation", () => {
  it("returns only the requested limit, newest first, from a larger match set", async () => {
    const { sessionId, dir } = workspace("Synax-glob-truncation-");
    const total = 400;
    for (let index = 0; index < total; index++) {
      const file = path.join(dir, `f${String(index).padStart(4, "0")}.txt`);
      fs.writeFileSync(file, "x\n");
      const seconds = 1_600_000_000 + index;
      fs.utimesSync(file, seconds, seconds);
    }

    const result = await fileGlobTool.execute({
      sessionId,
      runId: null,
      stepId: null,
      toolCallId: "glob-truncation",
      toolId: "file.glob",
      category: "read",
      mutability: "read",
      args: { pattern: "**/*.txt", limit: 25 },
    });

    const files = (result.result as { files?: string[] }).files ?? [];
    expect(files).toHaveLength(25);
    expect(files.at(0)).toBe("f0399.txt");
    expect(files.at(-1)).toBe("f0375.txt");
  });
});
