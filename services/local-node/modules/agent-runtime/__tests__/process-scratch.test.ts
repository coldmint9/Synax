import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DATA_ROOT } from "../../../infrastructure/runtime/env.js";
import {
  assertAllowedWorkspaceWrite,
  ensureSessionProcessScratchDir,
  canonicalPath,
  inspectWorkspaceProcessWrite,
  isInsideProcessScratch,
  PROCESS_SCRATCH_DIRECTORY,
  processArtifactWriteMessage,
  sessionProcessScratchDir,
} from "../process-scratch.js";
import { sessionHomeName } from "../tools/session-home.js";
import { fileWriteTool } from "../tools/file-write.js";
import { bashTool } from "../tools/bash.js";
import {
  clearSessionWorkspaceRoot,
  resolveWorkspacePath,
  setSessionWorkspaceRoot,
} from "../tools/workspace.js";
import { SESSION_CACHE_ROOTS } from "../session-home-gc.js";
import type { ToolExecutionInput } from "../contracts.js";

const sessionIds: string[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const sessionId of sessionIds.splice(0)) clearSessionWorkspaceRoot(sessionId);
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function callInput(sessionId: string, toolId: string, args: unknown): ToolExecutionInput {
  return {
    sessionId,
    runId: null,
    stepId: null,
    toolCallId: `call_${toolId}_${Math.random().toString(36).slice(2)}`,
    toolId,
    category: toolId === "bash" ? "shell" : "write",
    mutability: toolId === "bash" ? "read" : "write",
    args,
  };
}

describe("inspectWorkspaceProcessWrite", () => {
  const roots = ["/repo"];

  it("blocks .visual-check and equivalent process directories anywhere in the workspace", () => {
    expect(inspectWorkspaceProcessWrite("/repo/.visual-check/goal-int-states-1280.png", roots)).toEqual({
      blocked: true,
      relativePath: ".visual-check/goal-int-states-1280.png",
      reason: "process-directory",
    });
    expect(inspectWorkspaceProcessWrite("/repo/src/.qa-check/shot.png", roots).blocked).toBe(true);
    expect(inspectWorkspaceProcessWrite("/repo/.acceptance-shots", roots).blocked).toBe(true);
    expect(inspectWorkspaceProcessWrite("/repo/visual-check/out.png", roots).blocked).toBe(true);
  });

  it("blocks throwaway screenshots at the workspace root but allows conventional root assets", () => {
    expect(inspectWorkspaceProcessWrite("/repo/verify-edges-900.png", roots)).toEqual({
      blocked: true,
      relativePath: "verify-edges-900.png",
      reason: "root-screenshot",
    });
    expect(inspectWorkspaceProcessWrite("/repo/pl-edit.png", roots).blocked).toBe(true);
    expect(inspectWorkspaceProcessWrite("/repo/favicon.png", roots).blocked).toBe(false);
    expect(inspectWorkspaceProcessWrite("/repo/logo.jpg", roots).blocked).toBe(false);
    expect(inspectWorkspaceProcessWrite("/repo/og-image.webp", roots).blocked).toBe(false);
  });

  it("allows legitimate source, tests, fixtures and docs, including images outside the root", () => {
    expect(inspectWorkspaceProcessWrite("/repo/src/app.ts", roots).blocked).toBe(false);
    expect(inspectWorkspaceProcessWrite("/repo/client/src/features/flow/ui/flow.css", roots).blocked).toBe(false);
    expect(inspectWorkspaceProcessWrite("/repo/docs/design/overview.md", roots).blocked).toBe(false);
    expect(inspectWorkspaceProcessWrite("/repo/fixtures/baseline.png", roots).blocked).toBe(false);
    expect(inspectWorkspaceProcessWrite("/repo/docs/visuals/board.png", roots).blocked).toBe(false);
    expect(inspectWorkspaceProcessWrite("/repo/README.md", roots).blocked).toBe(false);
    expect(inspectWorkspaceProcessWrite("/repo/index.html", roots).blocked).toBe(false);
  });

  it("does not treat a path outside the workspace as a workspace process artifact", () => {
    expect(inspectWorkspaceProcessWrite("/tmp/synax-tool-host/session/shot.jpg", roots).blocked).toBe(false);
  });
});

describe("session process scratch", () => {
  it("lives outside the workspace and is per-session", async () => {
    const dataRoot = await tempDir("synax-scratch-data-");
    const workspace = await tempDir("synax-scratch-ws-");
    const first = sessionProcessScratchDir(dataRoot, "ars_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const second = sessionProcessScratchDir(dataRoot, "ars_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    expect(first).toBe(path.join(dataRoot, PROCESS_SCRATCH_DIRECTORY, sessionHomeName("ars_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")));
    expect(first).not.toBe(second);
    expect(isInsideProcessScratch(first, workspace)).toBe(false);
    expect(path.relative(workspace, first).startsWith("..")).toBe(true);
    const ensured = await ensureSessionProcessScratchDir(dataRoot, "chat-42");
    expect(ensured).toBe(path.join(dataRoot, PROCESS_SCRATCH_DIRECTORY, "chat-42"));
    await writeFile(path.join(ensured, "note.txt"), "ok");
    expect(isInsideProcessScratch(path.join(ensured, "note.txt"), ensured)).toBe(true);
  });

  it("is collected with the other per-session cache roots", () => {
    expect(SESSION_CACHE_ROOTS).toContain(PROCESS_SCRATCH_DIRECTORY);
  });
});

describe("file.write process artifacts", () => {
  it("rejects a .visual-check write in the workspace and still writes legitimate source", async () => {
    const dir = await tempDir("synax-scratch-write-");
    const sessionId = "ars_process_scratch_write";
    sessionIds.push(sessionId);
    setSessionWorkspaceRoot(sessionId, dir);
    await expect(
      fileWriteTool.execute(
        callInput(sessionId, "file.write", {
          path: ".visual-check/goal-int-states-1280.png",
          content: "png",
        }),
      ),
    ).rejects.toThrow(/Process artifacts cannot be written inside the workspace/);
    await expect(
      fileWriteTool.execute(
        callInput(sessionId, "file.write", {
          path: "verify-edges-900.png",
          content: "png",
        }),
      ),
    ).rejects.toThrow(/session scratch directory/);
    const source = await fileWriteTool.execute(
      callInput(sessionId, "file.write", {
        path: "src/app.ts",
        content: "export const ok = true;\n",
      }),
    );
    expect(source.result).toMatchObject({ path: "src/app.ts" });
    expect(await readFile(path.join(dir, "src/app.ts"), "utf8")).toBe("export const ok = true;\n");
    const scratch = sessionProcessScratchDir(DATA_ROOT, sessionId);
    expect(inspectWorkspaceProcessWrite(path.join(dir, ".visual-check/x.png"), [dir]).blocked).toBe(true);
    expect(isInsideProcessScratch(scratch, dir)).toBe(false);
  });

  it("allows writing into the session scratch directory even for a restricted session", async () => {
    const dir = await tempDir("synax-scratch-allow-");
    const sessionId = "ars_process_scratch_allow";
    sessionIds.push(sessionId);
    setSessionWorkspaceRoot(sessionId, dir);
    const scratch = await ensureSessionProcessScratchDir(DATA_ROOT, sessionId);
    const target = path.join(scratch, "goal-int-states-1280.png");
    const resolved = resolveWorkspacePath(target, sessionId);
    expect(resolved).toBe(canonicalPath(target));
    const result = await fileWriteTool.execute(
      callInput(sessionId, "file.write", {
        path: target,
        content: "png-bytes",
      }),
    );
    expect(await readFile(target, "utf8")).toBe("png-bytes");
    expect(String((result.result as { path?: string }).path)).toContain(scratch);
  });
});

describe("bash process artifacts", () => {
  it("blocks a command that would create .visual-check in the workspace and names the scratch directory", async () => {
    const dir = await tempDir("synax-scratch-bash-");
    const sessionId = "ars_process_scratch_bash";
    sessionIds.push(sessionId);
    setSessionWorkspaceRoot(sessionId, dir);
    const result = await bashTool.execute(
      callInput(sessionId, "bash", { command: "mkdir -p .visual-check && touch .visual-check/shot.png" }),
    );
    expect(result.displaySummary).toMatch(/process artifact/i);
    const stderr = String((result.result as { stderr?: string }).stderr ?? "");
    expect(stderr).toContain("Process artifacts cannot be written inside the workspace");
    expect(stderr).toContain(sessionProcessScratchDir(DATA_ROOT, sessionId));
    await expect(readFile(path.join(dir, ".visual-check/shot.png"), "utf8")).rejects.toThrow();
  });

  it("still allows listing or removing an existing process dump, and running ordinary project commands", async () => {
    const dir = await tempDir("synax-scratch-bash-ok-");
    const sessionId = "ars_process_scratch_bash_ok";
    sessionIds.push(sessionId);
    setSessionWorkspaceRoot(sessionId, dir);
    await mkdir(path.join(dir, ".visual-check"), { recursive: true });
    await writeFile(path.join(dir, ".visual-check/old.png"), "old");
    const listed = await bashTool.execute(callInput(sessionId, "bash", { command: "ls .visual-check" }));
    expect((listed.result as { exitCode?: number }).exitCode).toBe(0);
    const removed = await bashTool.execute(callInput(sessionId, "bash", { command: "rm -rf .visual-check" }));
    expect((removed.result as { exitCode?: number }).exitCode).toBe(0);
    const echoed = await bashTool.execute(callInput(sessionId, "bash", { command: "echo ok" }));
    expect((echoed.result as { stdout?: string }).stdout).toContain("ok");
  });
});

describe("assertAllowedWorkspaceWrite", () => {
  it("points a blocked write at the scratch directory", () => {
    const scratch = "/tmp/synax-process-scratch/session";
    expect(() =>
      assertAllowedWorkspaceWrite("/repo/.visual-check/x.png", ["/repo"], scratch),
    ).toThrow(processArtifactWriteMessage({
      blocked: true,
      relativePath: ".visual-check/x.png",
      reason: "process-directory",
    }, scratch));
    expect(() => assertAllowedWorkspaceWrite(path.join(scratch, "x.png"), ["/repo"], scratch)).not.toThrow();
  });
});
