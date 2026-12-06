import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editTool, multiEditTool } from "../tools/edit.js";
import { FileEditError } from "../tools/edit-diagnostics.js";
import { recordSessionFileRead } from "../read-tracker.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { toolRegistry } from "../tool-registry.js";
import { agentRuntimeStore } from "../session-store.js";
import { permissionPolicy } from "../permission-policy.js";
import type { ToolExecutionInput } from "../contracts.js";
import {
  clearSessionWorkspaceRoot,
  setSessionWorkspaceRoot,
} from "../tools/workspace.js";
import {
  executorInput,
  resetAgentRuntimeFixtures,
} from "./agent-runtime-fixtures.js";

const sessionIds: string[] = [];
const tempDirs: string[] = [];
const previousEngine = process.env.SYNAX_FILE_EDIT_ENGINE;
const hasRustSidecar = [
  path.resolve("runtime-sidecar/target/release/synax-runtime-sidecar"),
  path.resolve("runtime-sidecar/target/debug/synax-runtime-sidecar"),
].some((candidate) => fs.existsSync(candidate));
const registryIt = hasRustSidecar ? it : it.skip;

beforeEach(() => {
  process.env.SYNAX_FILE_EDIT_ENGINE = "typescript";
});

afterEach(() => {
  if (previousEngine === undefined) delete process.env.SYNAX_FILE_EDIT_ENGINE;
  else process.env.SYNAX_FILE_EDIT_ENGINE = previousEngine;
  for (const sessionId of sessionIds.splice(0)) clearSessionWorkspaceRoot(sessionId);
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function workspace(prefix: string): { sessionId: string; dir: string } {
  const dir = tempDir(prefix);
  const sessionId = `ars_file_edit_${sessionIds.length}`;
  sessionIds.push(sessionId);
  setSessionWorkspaceRoot(sessionId, dir);
  return { sessionId, dir };
}

function callInput(sessionId: string, toolId: string, args: unknown): ToolExecutionInput {
  return {
    sessionId,
    runId: null,
    stepId: null,
    toolCallId: `call_${toolId}_${Math.random().toString(36).slice(2)}`,
    toolId,
    category: "write",
    mutability: "write",
    args,
  };
}

function write(dir: string, name: string, content: string | Buffer, mode?: number): string {
  const target = path.join(dir, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  if (mode !== undefined) fs.chmodSync(target, mode);
  return target;
}

async function failure(value: unknown): Promise<FileEditError> {
  let error: unknown;
  try {
    await value;
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(FileEditError);
  return error as FileEditError;
}

describe("file.edit", () => {
  it("replaces one exact string and returns the receipt", async () => {
    const { sessionId, dir } = workspace("Synax-edit-basic-");
    write(dir, "target.ts", "export const value = 1;\n");
    recordSessionFileRead(sessionId, "target.ts");

    const result = await editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts",
      old_string: "value = 1",
      new_string: "value = 2",
    }));

    expect(result.result).toMatchObject({
      path: "target.ts",
      changed: true,
      replacements: 1,
      mode: "typescript",
    });
    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8"))
      .toBe("export const value = 2;\n");
  });

  it("requires a prior read", async () => {
    const { sessionId, dir } = workspace("Synax-edit-unread-");
    write(dir, "target.ts", "old\n");

    const error = await failure(editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts",
      old_string: "old",
      new_string: "new",
    })));

    expect(error.diagnostic.code).toBe("EDIT_FILE_NOT_READ");
    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8")).toBe("old\n");
  });

  it("rejects a file that changed on disk after the read", async () => {
    const { sessionId, dir } = workspace("Synax-edit-stale-");
    write(dir, "target.ts", "old\n");
    recordSessionFileRead(sessionId, "target.ts");
    write(dir, "target.ts", "changed externally\n");

    const error = await failure(editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts",
      old_string: "old",
      new_string: "new",
    })));

    expect(error.diagnostic.code).toBe("EDIT_STALE_BASELINE");
    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8")).toBe("changed externally\n");
  });

  it("reports a missing old string and an ambiguous match", async () => {
    const { sessionId, dir } = workspace("Synax-edit-errors-");
    write(dir, "target.ts", "a\nb\na\n");
    recordSessionFileRead(sessionId, "target.ts");

    const missing = await failure(editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts", old_string: "missing", new_string: "x",
    })));
    expect(missing.diagnostic.code).toBe("EDIT_NOT_FOUND");

    const ambiguous = await failure(editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts", old_string: "a", new_string: "x",
    })));
    expect(ambiguous.diagnostic.code).toBe("EDIT_NOT_UNIQUE");
    expect(ambiguous.diagnostic.occurrences).toBe(2);
    expect(ambiguous.diagnostic.candidateLines).toEqual([1, 3]);
  });

  it("replace_all changes every occurrence", async () => {
    const { sessionId, dir } = workspace("Synax-edit-all-");
    write(dir, "target.ts", "a a a\n");
    recordSessionFileRead(sessionId, "target.ts");

    const result = await editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts", old_string: "a", new_string: "x", replace_all: true,
    }));

    expect(result.result).toMatchObject({ replacements: 3, changed: true });
    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8")).toBe("x x x\n");
  });

  it("supports deletion with an empty new_string and rejects empty/no-op edits", async () => {
    const { sessionId, dir } = workspace("Synax-edit-delete-");
    write(dir, "target.ts", "keep\nremove\n");
    recordSessionFileRead(sessionId, "target.ts");

    await editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts", old_string: "remove\n", new_string: "",
    }));
    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8")).toBe("keep\n");

    expect(editTool.inputSchema!.safeParse({
      file_path: "target.ts", old_string: "", new_string: "x",
    }).success).toBe(false);

    const noOp = await failure(editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts", old_string: "keep", new_string: "keep",
    })));
    expect(noOp.diagnostic.code).toBe("EDIT_NO_OP");
  });

  it("treats replacement text literally", async () => {
    const { sessionId, dir } = workspace("Synax-edit-literal-");
    write(dir, "target.ts", "const s = 'old';\n");
    recordSessionFileRead(sessionId, "target.ts");

    await editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts",
      old_string: "'old'",
      new_string: "'$1 $& \\\\'",
    }));

    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8"))
      .toBe("const s = '$1 $& \\\\';\n");
  });

  it("preserves CRLF, BOM, a missing final newline and the file mode", async () => {
    const { sessionId, dir } = workspace("Synax-edit-format-");
    const bom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("one\r\ntwo", "utf8"),
    ]);
    write(dir, "target.ts", bom, 0o755);
    recordSessionFileRead(sessionId, "target.ts");

    await editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts", old_string: "one", new_string: "ONE",
    }));

    const bytes = fs.readFileSync(path.join(dir, "target.ts"));
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.subarray(3).toString("utf8")).toBe("ONE\r\ntwo");
    expect(fs.statSync(path.join(dir, "target.ts")).mode & 0o777).toBe(0o755);
  });

  it("edits Chinese text without a byte-boundary failure", async () => {
    const { sessionId, dir } = workspace("Synax-edit-cjk-");
    write(dir, "target.ts", "const 标题 = '你好🙂';\n");
    recordSessionFileRead(sessionId, "target.ts");

    await editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "target.ts", old_string: "你好🙂", new_string: "再见🙂",
    }));

    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8"))
      .toBe("const 标题 = '再见🙂';\n");
  });

  it("fails for a missing file and refuses to escape the workspace", async () => {
    const { sessionId, dir } = workspace("Synax-edit-paths-");
    const missing = await failure(editTool.execute(callInput(sessionId, "file.edit", {
      file_path: "missing.ts", old_string: "a", new_string: "b",
    })));
    expect(missing.diagnostic.code).toBe("EDIT_FILE_NOT_FOUND");

    let escaped: unknown;
    try {
      await editTool.execute(callInput(sessionId, "file.edit", {
        file_path: "../escape.ts", old_string: "a", new_string: "b",
      }));
    } catch (caught) {
      escaped = caught;
    }
    expect(escaped).toBeInstanceOf(FileEditError);
    expect(["EDIT_PATH_ESCAPE", "EDIT_FILE_NOT_FOUND"])
      .toContain((escaped as FileEditError).diagnostic.code);
    expect(fs.existsSync(path.join(dir, "..", "escape.ts"))).toBe(false);
  });

  it("accepts an absolute path inside a member workspace root", async () => {
    const first = tempDir("Synax-edit-root-first-");
    const second = tempDir("Synax-edit-root-second-");
    const session = agentSessionRuntime.create({ ...executorInput, workDir: first });
    sessionIds.push(session.id);
    setSessionWorkspaceRoot(session.id, first);
    agentRuntimeStore.updateSessionMetadata(session.id, {
      backend: {
        workDir: first,
        workspaceRoots: [
          { id: session.projectId, name: "First", path: first, role: "primary", status: "available" },
          { id: "second", name: "Second", path: second, role: "reference", status: "available" },
        ],
      },
    });
    const target = write(second, "b.ts", "old\n");
    recordSessionFileRead(session.id, target);

    await editTool.execute(callInput(session.id, "file.edit", {
      file_path: target, old_string: "old", new_string: "new",
    }));

    expect(fs.readFileSync(target, "utf8")).toBe("new\n");
  });

  registryIt("goes through approval and applies once on resume", async () => {
    await resetAgentRuntimeFixtures();
    const { dir } = workspace("Synax-edit-approval-");
    const session = agentSessionRuntime.create({ ...executorInput, workDir: dir });
    sessionIds.push(session.id);
    setSessionWorkspaceRoot(session.id, dir);
    write(dir, "target.ts", "old\n");
    const read = await toolRegistry.execute(session.id, "file.read", { path: "target.ts" });
    expect(read.record.status).toBe("completed");

    const pending = await toolRegistry.execute(session.id, "file.edit", {
      file_path: "target.ts",
      old_string: "old",
      new_string: "new",
    });
    expect(pending.record.status).toBe("pending");
    expect(pending.permission?.metadata.args).toMatchObject({ file_path: "target.ts" });
    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8")).toBe("old\n");

    const approved = permissionPolicy.reply(session.id, pending.permission!.id, "once");
    const result = await toolRegistry.resumePending(session.id, approved);
    expect(result.record.status, result.record.error ?? "").toBe("completed");
    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8")).toBe("new\n");
  });
});

describe("file.multi_edit", () => {
  it("applies edits in order against the accumulating text", async () => {
    const { sessionId, dir } = workspace("Synax-multi-edit-");
    write(dir, "target.ts", "alpha\n");
    recordSessionFileRead(sessionId, "target.ts");

    const result = await multiEditTool.execute(callInput(sessionId, "file.multi_edit", {
      file_path: "target.ts",
      edits: [
        { old_string: "alpha", new_string: "beta" },
        { old_string: "beta", new_string: "gamma" },
      ],
    }));

    expect(result.result).toMatchObject({ replacements: 2, changed: true });
    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8")).toBe("gamma\n");
  });

  it("writes nothing when a later edit fails", async () => {
    const { sessionId, dir } = workspace("Synax-multi-edit-fail-");
    write(dir, "target.ts", "alpha\n");
    recordSessionFileRead(sessionId, "target.ts");

    const error = await failure(multiEditTool.execute(callInput(sessionId, "file.multi_edit", {
      file_path: "target.ts",
      edits: [
        { old_string: "alpha", new_string: "beta" },
        { old_string: "missing", new_string: "x" },
      ],
    })));

    expect(error.diagnostic.code).toBe("EDIT_NOT_FOUND");
    expect(error.diagnostic.editIndex).toBe(1);
    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8")).toBe("alpha\n");
  });

  it("supports replace_all in an intermediate edit", async () => {
    const { sessionId, dir } = workspace("Synax-multi-edit-all-");
    write(dir, "target.ts", "a a\n");
    recordSessionFileRead(sessionId, "target.ts");

    await multiEditTool.execute(callInput(sessionId, "file.multi_edit", {
      file_path: "target.ts",
      edits: [
        { old_string: "a", new_string: "b", replace_all: true },
        { old_string: "b b", new_string: "c" },
      ],
    }));

    expect(fs.readFileSync(path.join(dir, "target.ts"), "utf8")).toBe("c\n");
  });

  it("rejects an empty edits array at the schema", () => {
    expect(multiEditTool.inputSchema!.safeParse({
      file_path: "target.ts", edits: [],
    }).success).toBe(false);
    expect(multiEditTool.inputSchema!.safeParse({
      file_path: "target.ts",
      edits: [{ old_string: "a", new_string: "b" }],
    }).success).toBe(true);
  });
});
