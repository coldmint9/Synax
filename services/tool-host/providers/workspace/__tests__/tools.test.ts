import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ToolHostError, type ToolProvider } from "../../../protocol.js";
import { createWorkspaceProvider } from "../index.js";
import { terminateWorkspaceProcesses } from "../session-binding.js";
import {
  collect,
  executionOf,
  makeWorkspace,
  openSession,
  removeWorkspace,
  testCall,
  testContext,
} from "./fixtures.js";

const SESSION = "s_tools";
const NON_GIT_SESSION = "s_tools_nongit";
const UNRESTRICTED_SESSION = "s_tools_unrestricted";
const root = makeWorkspace();
const nonGitRoot = makeWorkspace("synax-workspace-provider-nongit-");

let provider: ToolProvider;

function git(args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

beforeAll(async () => {
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "notes.txt"), "hello\nworld\n");
  writeFileSync(join(root, "src", "a.ts"), "const needle = 1;\n");
  writeFileSync(join(root, "src", "patch-target.ts"), "export const value = 1;\n");
  writeFileSync(join(root, "tracked.txt"), "first\n");
  git(["init", "-q"]);
  git(["add", "."]);
  git(["-c", "user.email=test@example.com", "-c", "user.name=test", "commit", "-qm", "init"]);
  writeFileSync(join(root, "tracked.txt"), "first\nsecond\n");
  writeFileSync(join(nonGitRoot, "plain.txt"), "not a repository\n");

  provider = createWorkspaceProvider({ includePython: true });
  await openSession(provider, SESSION, root);
  await openSession(provider, NON_GIT_SESSION, nonGitRoot);
  await openSession(provider, UNRESTRICTED_SESSION, root, {
    unrestricted: true,
  });
});

afterAll(async () => {
  await provider.closeSession?.(SESSION);
  await provider.closeSession?.(NON_GIT_SESSION);
  await provider.closeSession?.(UNRESTRICTED_SESSION);
  await terminateWorkspaceProcesses();
  removeWorkspace(root);
  removeWorkspace(nonGitRoot);
});

async function run(
  tool: string,
  input: unknown,
  options: {
    sessionId?: string;
    readOnly?: boolean;
    unrestricted?: boolean;
  } = {},
) {
  const sessionId = options.sessionId ?? SESSION;
  const context = testContext({
    sessionId,
    workspaceRoot: sessionId === NON_GIT_SESSION ? nonGitRoot : root,
    readOnly: options.readOnly,
    unrestricted: options.unrestricted,
  });
  return collect(provider.execute(testCall(tool, input, context), context));
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 5_000,
): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs)
      throw new Error("condition was not met before the timeout");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("file.read", () => {
  it("reads a workspace file", async () => {
    const execution = executionOf(await run("file.read", { path: "notes.txt" }));
    expect(execution.outcome).toBeUndefined();
    expect(execution.result).toMatchObject({
      path: "notes.txt",
      content: "hello\nworld\n",
      eof: true,
    });
  });

  it("denies a path outside the workspace", async () => {
    const execution = executionOf(
      await run("file.read", { path: "../escape.txt" }),
    );
    expect(execution.outcome).toBe("denied");
    expect(execution.displaySummary).toContain("Path escapes workspace boundary");
  });
});

describe("file.list", () => {
  it("lists one directory", async () => {
    const execution = executionOf(await run("file.list", { path: "." }));
    expect(execution.result).toMatchObject({
      effectiveLimit: 100,
      truncated: false,
    });
    const items = (execution.result as { items: Array<{ name: string }> }).items;
    expect(items.map((item) => item.name)).toContain("notes.txt");
    expect(items.map((item) => item.name)).toContain("src");
  });

  it("denies a path outside the workspace", async () => {
    const execution = executionOf(await run("file.list", { path: "../" }));
    expect(execution.outcome).toBe("denied");
  });
});

describe("file.glob", () => {
  it("finds files by pattern", async () => {
    const execution = executionOf(
      await run("file.glob", { pattern: "**/*.ts" }),
    );
    expect(execution.result).toMatchObject({ pattern: "**/*.ts" });
    const files = (execution.result as { files: string[] }).files;
    expect(files).toContain("src/a.ts");
    expect(files).toContain("src/patch-target.ts");
  });

  it("rejects a base path that is a file", async () => {
    const execution = executionOf(
      await run("file.glob", { pattern: "**/*.ts", path: "notes.txt" }),
    );
    expect(execution.outcome).toBe("failed");
    expect(execution.displaySummary).toBe("path must point to a directory.");
  });
});

describe("rg", () => {
  it("returns matching lines", async () => {
    const execution = executionOf(await run("rg", { query: "needle" }));
    expect(execution.result).toMatchObject({ query: "needle" });
    const hits = (
      execution.result as { hits: Array<{ path: string; line: number; preview: string }> }
    ).hits;
    expect(hits).toContainEqual(
      expect.objectContaining({
        path: "src/a.ts",
        line: 1,
        preview: "const needle = 1;",
      }),
    );
  });

  it("rejects a call without a query", async () => {
    const execution = executionOf(await run("rg", {}));
    expect(execution.outcome).toBe("failed");
    expect(execution.displaySummary).toContain("Tool input rejected for rg");
  });
});

describe("bash", () => {
  it.skipIf(process.platform === "win32")("runs a foreground command", async () => {
    const execution = executionOf(
      await run("bash", { command: "printf 'hi\\n'" }),
    );
    expect(execution.result).toMatchObject({
      exitCode: 0,
      stdout: "hi\n",
      stderr: "",
    });
  });

  it("denies a workdir outside the workspace", async () => {
    const execution = executionOf(
      await run("bash", { command: "echo hi", workdir: "../" }),
    );
    expect(execution.outcome).toBe("denied");
    expect(execution.displaySummary).toContain("Path escapes workspace boundary");
  });

  it("reads an external path when the gateway released the boundary", async () => {
    const outside = makeWorkspace("synax-workspace-provider-outside-");
    writeFileSync(join(outside, "marker.txt"), "visible");
    try {
      const execution = executionOf(
        await run(
          "bash",
          { command: `ls -d "${outside}"` },
          { sessionId: UNRESTRICTED_SESSION, unrestricted: true },
        ),
      );
      expect(execution.outcome).toBeUndefined();
      expect(execution.result).toMatchObject({ exitCode: 0 });
      expect(String((execution.result as { stdout?: string }).stdout)).toContain(
        outside,
      );
    } finally {
      removeWorkspace(outside);
    }
  });

  it("still denies the same path without the unrestricted tier", async () => {
    const outside = makeWorkspace("synax-workspace-provider-outside-");
    try {
      const execution = executionOf(
        await run("bash", { command: `ls -d "${outside}"` }),
      );
      expect(execution.outcome).toBe("denied");
      expect(execution.displaySummary).toContain("Path escapes workspace boundary");
    } finally {
      removeWorkspace(outside);
    }
  });

  it.skipIf(process.platform === "win32")(
    "kills the process group when the call is cancelled",
    async () => {
    const controller = new AbortController();
    const context = testContext({
      sessionId: SESSION,
      workspaceRoot: root,
      signal: controller.signal,
    });
    const pidFile = join(root, "leader.pid");
    const collected = collect(
      provider.execute(
        testCall(
          "bash",
          { command: "echo $$ | tee leader.pid; exec sleep 30" },
          context,
        ),
        context,
      ),
    );
    await waitFor(
      () =>
        existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().length > 0,
    );
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    expect(Number.isInteger(pid)).toBe(true);

    controller.abort(
      new ToolHostError(499, "REQUEST_ABORTED", "cancelled by test"),
    );
    await expect(collected).rejects.toMatchObject({ code: "REQUEST_ABORTED" });

    
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    });
    expect(() => process.kill(-pid, 0)).toThrow();
  }, 20_000);
});

describe("run", () => {
  it("runs a direct argv command", async () => {
    const execution = executionOf(
      await run("run", {
        argv: ["node", "-e", "console.log('hello-run')"],
      }),
    );
    expect(execution.result).toMatchObject({
      mode: "argv",
      exitCode: 0,
      stdout: "hello-run\n",
    });
  });

  it("denies a workdir outside the workspace", async () => {
    const execution = executionOf(
      await run("run", { argv: ["echo", "hi"], workdir: "../" }),
    );
    expect(execution.outcome).toBe("denied");
  });
});

describe("python.run", () => {
  it("runs code in the existing sandbox", async () => {
    const execution = executionOf(
      await run("python.run", { code: "print(6 * 7)" }),
    );
    expect(execution.outcome).toBeUndefined();
    expect(execution.result).toMatchObject({ exitCode: 0, stdout: "42\n" });
  });

  it("denies a workdir outside the workspace", async () => {
    const execution = executionOf(
      await run("python.run", { code: "print(1)", workdir: "../" }),
    );
    expect(execution.outcome).toBe("denied");
    expect(execution.displaySummary).toContain("Path escapes workspace boundary");
  });
});

describe("file.edit", () => {
  it("applies an exact edit after a read", async () => {
    writeFileSync(join(root, "src", "patch-target.ts"), "export const value = 1;\n");
    await run("file.read", { path: "src/patch-target.ts" });
    const execution = executionOf(await run("file.edit", {
      file_path: "src/patch-target.ts",
      old_string: "export const value = 1;",
      new_string: "export const value = 2;",
    }));
    expect(execution.result).toMatchObject({
      path: "src/patch-target.ts",
      changed: true,
      replacements: 1,
    });
    expect(readFileSync(join(root, "src", "patch-target.ts"), "utf8")).toBe(
      "export const value = 2;\n",
    );
  });

  it("rejects a missing old_string and writes nothing", async () => {
    writeFileSync(join(root, "src", "a.ts"), "const needle = 1;\n");
    await run("file.read", { path: "src/a.ts" });
    const execution = executionOf(
      await run("file.edit", {
        file_path: "src/a.ts",
        old_string: "text that is not there",
        new_string: "x",
      }),
    );
    expect(execution.outcome).toBe("failed");
    expect(execution.result).toMatchObject({
      error: true,
      applied: false,
      code: "EDIT_NOT_FOUND",
      path: "src/a.ts",
    });
    expect(readFileSync(join(root, "src", "a.ts"), "utf8")).toBe(
      "const needle = 1;\n",
    );
  });

  it("requires a file read even when search has found the exact text", async () => {
    const path = "src/unread.ts";
    writeFileSync(join(root, path), "const unread = 1;\n");
    const edit = { file_path: path, old_string: "const unread = 1;", new_string: "const unread = 2;" };
    const search = executionOf(await run("rg", { path, query: edit.old_string }));
    expect(search.result).toMatchObject({ hits: [{ path, line: 1, preview: edit.old_string }] });

    const failed = executionOf(await run("file.edit", edit));
    expect(failed.outcome).toBe("failed");
    expect(failed.result).toMatchObject({ code: "EDIT_FILE_NOT_READ", applied: false });
    expect(readFileSync(join(root, path), "utf8")).toBe("const unread = 1;\n");

    await run("file.read", { path });
    const applied = executionOf(await run("file.edit", edit));
    expect(applied.result).toMatchObject({ path, changed: true });
    expect(readFileSync(join(root, path), "utf8")).toBe("const unread = 2;\n");
  });

  it("denies a path outside the workspace", async () => {
    const execution = executionOf(
      await run("file.edit", {
        file_path: "../escape.ts",
        old_string: "a",
        new_string: "b",
      }),
    );
    expect(execution.outcome).toBe("denied");
    expect(execution.displaySummary).toContain("Path escapes workspace boundary");
  });
});

describe("file.multi_edit", () => {
  it("applies edits in order against the accumulating text", async () => {
    writeFileSync(join(root, "src", "a.ts"), "const needle = 1;\n");
    await run("file.read", { path: "src/a.ts" });
    const execution = executionOf(
      await run("file.multi_edit", {
        file_path: "src/a.ts",
        edits: [
          { old_string: "needle", new_string: "value" },
          { old_string: "value = 1", new_string: "value = 2" },
        ],
      }),
    );
    expect(execution.result).toMatchObject({ changed: true, replacements: 2 });
    expect(readFileSync(join(root, "src", "a.ts"), "utf8")).toBe(
      "const value = 2;\n",
    );
  });

  it("writes nothing when a later edit fails", async () => {
    writeFileSync(join(root, "src", "a.ts"), "const needle = 1;\n");
    await run("file.read", { path: "src/a.ts" });
    const before = readFileSync(join(root, "src", "a.ts"), "utf8");
    const execution = executionOf(
      await run("file.multi_edit", {
        file_path: "src/a.ts",
        edits: [
          { old_string: "needle", new_string: "value" },
          { old_string: "missing", new_string: "x" },
        ],
      }),
    );
    expect(execution.outcome).toBe("failed");
    expect(execution.result).toMatchObject({ code: "EDIT_NOT_FOUND", editIndex: 1 });
    expect(readFileSync(join(root, "src", "a.ts"), "utf8")).toBe(before);
  });
});

describe("diff.read", () => {
  it("summarises the working tree diff", async () => {
    const execution = executionOf(await run("diff.read", {}));
    const summary = (execution.result as { summary: string }).summary;
    expect(summary).toContain("tracked.txt");
  });

  it("fails outside a git working directory", async () => {
    const execution = executionOf(
      await run("diff.read", {}, { sessionId: NON_GIT_SESSION }),
    );
    expect(execution.outcome).toBe("failed");
    expect(execution.displaySummary).toMatch(/not a git repository/i);
  });
});

describe("webSearch", () => {
  it("returns parsed results from the configured search channel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          '<html><body><div class="result">' +
            '<a class="result__a" href="https://example.com/a">Example A</a>' +
            '<a class="result__snippet">Snippet A</a>' +
            "</div></body></html>",
          { status: 200, headers: { "content-type": "text/html" } },
        ),
      ),
    );
    try {
      const execution = executionOf(await run("webSearch", { query: "example" }));
      expect(execution.result).toMatchObject({
        type: "web_search_results",
        provider: "DuckDuckGo",
        query: "example",
        results: [
          {
            title: "Example A",
            url: "https://example.com/a",
            snippet: "Snippet A",
          },
        ],
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects a call without a query or queries", async () => {
    const execution = executionOf(await run("webSearch", {}));
    expect(execution.outcome).toBe("failed");
    expect(execution.displaySummary).toContain("Tool input rejected for webSearch");
  });
});
