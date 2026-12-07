import fs from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertSessionFileReadForWrite,
  clearSessionFileRead,
  clearSessionFileReads,
  extractBashReadPaths,
  recordSessionFileRead,
  rebuildSessionFileReads,
} from "../read-tracker.js";
import type { ToolCallRecord, ToolExecutionResult } from "../contracts.js";
import { fileReadTool } from "../tools/file-read.js";
import { fileWriteTool } from "../tools/file-write.js";
import { editTool } from "../tools/edit.js";
import { agentSessionRuntime } from "../session-runtime.js";
import {
  clearSessionWorkspaceRoot,
  setSessionWorkspaceRoot,
  workspaceRoot,
} from "../tools/workspace.js";

describe("extractBashReadPaths", () => {
  it("accepts simple cat/head/tail without pipes", () => {
    expect(extractBashReadPaths("cat src/foo.ts")).toEqual(["src/foo.ts"]);
    expect(extractBashReadPaths("head -n 20 README.md")).toEqual(["README.md"]);
  });

  it("rejects piped commands", () => {
    expect(extractBashReadPaths("cat foo.ts | grep bar")).toEqual([]);
  });
});

function makeRecord(partial: Partial<ToolCallRecord>): ToolCallRecord {
  return {
    id: "tc-1",
    sessionId: "sess-read-tracker",
    runId: "run-1",
    stepId: "step-1",
    modelToolCallId: null,
    toolId: "file.read",
    category: "read",
    mutability: "read",
    argsHash: "",
    inputSummary: "",
    inputRef: null,
    outputSummary: "",
    outputRef: null,
    status: "completed",
    permissionDecisionId: null,
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    error: null,
    ...partial,
  };
}

function runEdit(
  sessionId: string,
  args: { path: string; content?: string; oldString?: string },
  toolCallId = "test-file-edit",
  recordRead = true,
): ToolExecutionResult | Promise<ToolExecutionResult> {
  const absolutePath = path.join(workspaceRoot(sessionId), args.path);
  const current = fs.existsSync(absolutePath)
    ? fs.readFileSync(absolutePath, "utf8")
    : "";
  if (recordRead) recordSessionFileRead(sessionId, args.path);
  return editTool.execute({
    sessionId,
    runId: null,
    stepId: null,
    toolCallId,
    toolId: "file.edit",
    category: "write",
    mutability: "write",
    args: {
      file_path: args.path,
      old_string: args.oldString ?? current,
      new_string: args.content ?? "",
    },
  });
}

describe("rebuildSessionFileReads", () => {
  const sessionId = "sess-read-tracker";

  it("rebuilds from completed file.read calls", () => {
    clearSessionFileReads(sessionId);
    rebuildSessionFileReads(sessionId, [
      makeRecord({ toolId: "file.read", inputRef: { path: "package.json" } }),
    ]);
    expect(() => rebuildSessionFileReads(sessionId, [])).not.toThrow();
  });

  it("replays this session own writes before a later patch", async () => {
    const session = "sess-read-tracker-own-write";
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "synax-read-tracker-replay-"),
    );
    try {
      setSessionWorkspaceRoot(session, dir);
      const relPath = "created-by-session.txt";
      
      fs.writeFileSync(path.join(dir, relPath), "written\n", "utf8");

      rebuildSessionFileReads(session, [
        makeRecord({
          sessionId: session,
          toolId: "file.write",
          category: "write",
          mutability: "write",
          inputRef: { path: relPath, content: "written\n" },
        }),
      ]);

      
      const edited = await runEdit(
        session,
        { path: relPath, content: "edited\n" },
        "replay-patch",
      );
      expect(edited.result).toMatchObject({ path: relPath });
      expect(fs.readFileSync(path.join(dir, relPath), "utf8")).toBe("edited\n");
    } finally {
      clearSessionFileReads(session);
      clearSessionWorkspaceRoot(session);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replays structured changes writes instead of dropping them", async () => {
    const session = "sess-read-tracker-changes-write";
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "synax-read-tracker-changes-"),
    );
    try {
      setSessionWorkspaceRoot(session, dir);
      const relPath = "edited-by-changes.txt";
      fs.writeFileSync(path.join(dir, relPath), "after\n", "utf8");

      
      rebuildSessionFileReads(session, [
        makeRecord({
          sessionId: session,
          toolId: "file.edit",
          category: "write",
          mutability: "write",
          inputRef: { file_path: relPath },
        }),
      ]);

      
      expect(assertSessionFileReadForWrite(session, relPath)).toBe(false);
    } finally {
      clearSessionFileReads(session);
      clearSessionWorkspaceRoot(session);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("read-before-write path identity", () => {
  const sessions: string[] = [];
  const dirs: string[] = [];

  afterEach(() => {
    for (const sessionId of sessions.splice(0)) {
      clearSessionFileReads(sessionId);
      clearSessionWorkspaceRoot(sessionId);
    }
    for (const dir of dirs.splice(0))
      fs.rmSync(dir, { recursive: true, force: true });
  });

  function newWorkspace(prefix: string): { sessionId: string; dir: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const sessionId = `${prefix}${path.basename(dir)}`;
    dirs.push(dir);
    sessions.push(sessionId);
    setSessionWorkspaceRoot(sessionId, dir);
    return { sessionId, dir };
  }

  it("treats aliased spellings of one file as the same tracked path", async () => {
    const { sessionId, dir } = newWorkspace("synax-read-alias-");
    fs.writeFileSync(path.join(dir, "alias.txt"), "value\n", "utf8");

    
    recordSessionFileRead(sessionId, "sub/../alias.txt");
    const result = await runEdit(sessionId, {
      path: "alias.txt",
      content: "changed\n",
    });
    expect(result.result).toMatchObject({ path: "alias.txt" });
  });

  it("allows repeated edits of a file this session already wrote", async () => {
    const { sessionId, dir } = newWorkspace("synax-read-repeat-");
    const filePath = path.join(dir, "repeat.txt");
    fs.writeFileSync(filePath, "first\n", "utf8");
    
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(filePath, past, past);

    recordSessionFileRead(sessionId, "repeat.txt");

    const first = await runEdit(
      sessionId,
      { path: "repeat.txt", content: "second\n" },
      "repeat-1",
    );
    expect(first.result).toMatchObject({ path: "repeat.txt" });

    
    const second = await runEdit(
      sessionId,
      { path: "repeat.txt", content: "third\n" },
      "repeat-2",
    );
    expect(second.result).toMatchObject({ path: "repeat.txt" });
    expect(fs.readFileSync(filePath, "utf8")).toBe("third\n");
  });

  it("allows a patch right after file.write of the same path", async () => {
    const { sessionId, dir } = newWorkspace("synax-read-after-write-");
    const filePath = path.join(dir, "created.txt");
    fs.writeFileSync(filePath, "seed\n", "utf8");
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(filePath, past, past);
    recordSessionFileRead(sessionId, "created.txt");

    await fileWriteTool.execute({
      sessionId,
      runId: null,
      stepId: null,
      toolCallId: "write-1",
      toolId: "file.write",
      category: "write",
      mutability: "write",
      args: { path: "created.txt", content: "rewritten\n" },
    });

    const edited = await runEdit(
      sessionId,
      { path: "created.txt", content: "final\n" },
      "write-2",
    );
    expect(edited.result).toMatchObject({ path: "created.txt" });
    expect(fs.readFileSync(filePath, "utf8")).toBe("final\n");
  });

  it("auto-reads an existing file this session never read instead of failing", async () => {
    const { sessionId, dir } = newWorkspace("synax-read-guard-");
    const filePath = path.join(dir, "unread.txt");
    fs.writeFileSync(filePath, "secret\n", "utf8");

    const executeWrite = (content: string) =>
      fileWriteTool.execute({
        sessionId, runId: null, stepId: null, toolCallId: "unread-write",
        toolId: "file.write", category: "write", mutability: "write",
        args: { path: "unread.txt", content },
      });

    const first = await executeWrite("overwritten\n");
    expect(first.result).toMatchObject({ implicitRead: true });
    expect(fs.readFileSync(filePath, "utf8")).toBe("overwritten\n");

    
    const second = await executeWrite("again\n");
    expect(second.result).not.toMatchObject({ implicitRead: true });
  });

  it("still blocks file.write when the file changed on disk after the read", async () => {
    const { sessionId, dir } = newWorkspace("synax-read-external-");
    const filePath = path.join(dir, "external.txt");
    fs.writeFileSync(filePath, "one\n", "utf8");
    recordSessionFileRead(sessionId, "external.txt");

    
    const future = new Date(Date.now() + 60_000);
    fs.writeFileSync(filePath, "two\n", "utf8");
    fs.utimesSync(filePath, future, future);

    const executeWrite = () =>
      fileWriteTool.execute({
        sessionId, runId: null, stepId: null, toolCallId: "external-write",
        toolId: "file.write", category: "write", mutability: "write",
        args: { path: "external.txt", content: "two\n" },
      });
    await expect(Promise.resolve().then(executeWrite)).rejects.toThrow(
      /changed on disk/i,
    );
  });

  it("requires a prior read before editing", async () => {
    const { sessionId, dir } = newWorkspace("synax-edit-no-read-");
    const file = path.join(dir, "unread.txt");
    fs.writeFileSync(file, "original\n", "utf8");

    await expect(Promise.resolve().then(() =>
      runEdit(sessionId, { path: "unread.txt", content: "updated\n" }, "unread-edit", false),
    )).rejects.toThrow(/has not been read/i);
    expect(fs.readFileSync(file, "utf8")).toBe("original\n");

    await runEdit(sessionId, { path: "unread.txt", content: "updated\n" });
    expect(fs.readFileSync(file, "utf8")).toBe("updated\n");
    await runEdit(sessionId, { path: "unread.txt", content: "replaced\n" });
    expect(fs.readFileSync(file, "utf8")).toBe("replaced\n");
  });

  it("rejects an unmatched patch without overwriting the file", async () => {
    const { sessionId, dir } = newWorkspace("synax-patch-stale-");
    const file = path.join(dir, "unread.txt");
    fs.writeFileSync(file, "current\n", "utf8");

    await expect(Promise.resolve().then(() => runEdit(sessionId, {
      path: "unread.txt",
      oldString: "outdated",
    }))).rejects.toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("current\n");
  });
});

describe("content snapshot guard and patch precedence", () => {
  const workspaces: { sessionId: string; dir: string }[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const { sessionId, dir } of workspaces.splice(0)) {
      clearSessionFileReads(sessionId);
      clearSessionWorkspaceRoot(sessionId);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(content = "before\n", seedSnapshot = false) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-snapshot-"));
    const sessionId = path.basename(dir);
    workspaces.push({ sessionId, dir });
    setSessionWorkspaceRoot(sessionId, dir);
    const file = path.join(dir, "file.txt");
    fs.writeFileSync(file, content);
    const read = (maxBytes?: number) =>
      fileReadTool.execute({
        sessionId,
        runId: null,
        stepId: null,
        toolCallId: "read",
        toolId: "file.read",
        category: "read",
        mutability: "read",
        args: { path: "file.txt", maxBytes },
      });
    await read();
    if (seedSnapshot) recordSessionFileRead(sessionId, "file.txt", content, fs.statSync(file));
    const check = () => assertSessionFileReadForWrite(sessionId, "file.txt");
    let lastTouch = fs.statSync(file).mtimeMs;
    const touch = () => {
      lastTouch = Math.max(lastTouch, fs.statSync(file).mtimeMs) + 60_000;
      const time = new Date(lastTouch);
      fs.utimesSync(file, time, time);
    };
    return { sessionId, file, read, check, touch };
  }

  async function fileHandlePrototype(file: string): Promise<FileHandle> {
    const handle = await open(file);
    const prototype = Object.getPrototypeOf(handle);
    await handle.close();
    return prototype;
  }

  it("reuses the original file.read buffer without an extra disk read", async () => {
    const { file, read } = await setup();
    const spy = vi.spyOn(await fileHandlePrototype(file), "read");
    const fullRead = vi.spyOn(fs, "readFileSync");
    await read();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(fullRead).not.toHaveBeenCalled();
  });

  it("does not record newer metadata for bytes read before an external change", async () => {
    const { file, read, check, touch } = await setup();
    const proto = await fileHandlePrototype(file);
    const originalRead = proto.read;
    vi.spyOn(proto, "read").mockImplementationOnce((async function (
      this: FileHandle, buffer: Buffer, offset: number, length: number, position: number,
    ) {
      const content = await originalRead.bind(this)(buffer, offset, length, position);
      fs.writeFileSync(file, "edited\n");
      touch();
      return content;
    }) as FileHandle["read"]);
    await expect(read()).rejects.toThrow(/changed while reading/);
    expect(check).toThrow(/changed on disk/);
  });

  it("does not read content on the unchanged-metadata fast path", async () => {
    const { check } = await setup();
    const spy = vi.spyOn(fs, "readFileSync");
    expect(check).not.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  it("allows identical resaves and refreshes metadata after one comparison", async () => {
    const { file, check, touch } = await setup();
    fs.writeFileSync(file, "before\n");
    touch();
    const spy = vi.spyOn(fs, "readFileSync");
    expect(check).not.toThrow();
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    expect(check).not.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  it("blocks same-size external changes without advancing the baseline", async () => {
    const { file, check, touch, read } = await setup();
    fs.writeFileSync(file, "edited\n");
    touch();
    expect(check).toThrow(/changed on disk/);
    expect(check).toThrow(/changed on disk/);
    await read();
    expect(check).not.toThrow();
  });

  it("rejects size changes without reading content, even with the original mtime", async () => {
    const { file, check } = await setup();
    const stat = fs.statSync(file);
    fs.writeFileSync(file, "longer external content\n");
    fs.utimesSync(file, stat.atime, stat.mtime);
    const spy = vi.spyOn(fs, "readFileSync");
    expect(check).toThrow(/changed on disk/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not treat a partial page as a full snapshot", async () => {
    const { file, check, read, touch } = await setup("prefix original");
    await read(6);
    expect(check).not.toThrow();
    touch();
    expect(check).toThrow(/changed on disk/);
    await read();
    touch();
    expect(check).not.toThrow();
    fs.writeFileSync(file, "prefix modified");
    touch();
    expect(check).toThrow(/changed on disk/);
  });

  it("reuses file.write output as the next snapshot without extra reads", async () => {
    const { sessionId, check, touch } = await setup();
    const spy = vi.spyOn(fs, "readFileSync");
    await fileWriteTool.execute({
      sessionId,
      runId: null,
      stepId: null,
      toolCallId: "write",
      toolId: "file.write",
      category: "write",
      mutability: "write",
      args: { path: "file.txt", content: "after\n" },
    });
    expect(spy).not.toHaveBeenCalled();
    touch();
    expect(check).not.toThrow();
  });

  it("uses an LRU cache and fails closed after snapshot eviction", async () => {
    const oldest = await setup("a".repeat(1024 * 1024), true);
    const recent = await setup("b".repeat(1024 * 1024), true);
    for (let i = 0; i < 6; i++) await setup("c".repeat(1024 * 1024), true);
    oldest.check();
    await setup("d".repeat(1024 * 1024), true);
    oldest.touch();
    expect(oldest.check).not.toThrow();
    recent.touch();
    expect(recent.check).toThrow(/changed on disk/);
    await recent.read();
    expect(recent.check).not.toThrow();
  });

  it.each(["file", "session", "rebuild"])(
    "releases snapshot budget when clearing %s",
    async (kind) => {
      const kept = await setup("a".repeat(1024 * 1024), true);
      const removed = await setup("b".repeat(1024 * 1024), true);
      for (let i = 0; i < 6; i++) await setup("c".repeat(1024 * 1024), true);
      if (kind === "file") clearSessionFileRead(removed.sessionId, "file.txt");
      else if (kind === "session") clearSessionFileReads(removed.sessionId);
      else rebuildSessionFileReads(removed.sessionId, []);
      await setup("d".repeat(1024 * 1024), true);
      kept.touch();
      expect(kept.check).not.toThrow();
      
      expect(removed.check()).toBe(true);
    },
  );

  it("does not cache oversized files and requires a reread after metadata changes", async () => {
    const { check, touch } = await setup("a".repeat(1024 * 1024 + 1));
    expect(check).not.toThrow();
    touch();
    const spy = vi.spyOn(fs, "readFileSync");
    expect(check).toThrow(/changed on disk/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("applies an edit with an empty replacement as a deletion", async () => {
    const { sessionId, file, touch } = await setup();
    touch();
    await runEdit(sessionId, { path: "file.txt", content: "" });
    expect(fs.readFileSync(file, "utf8")).toBe("");
  });

  it("still supports intentional empty replacement without a prior edit", async () => {
    const { sessionId, file } = await setup();
    await runEdit(sessionId, { path: "file.txt", content: "" });
    expect(fs.readFileSync(file, "utf8")).toBe("");
  });
});
