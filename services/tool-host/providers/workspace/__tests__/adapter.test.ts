import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolProvider } from "../../../protocol.js";
import { tryGetSessionWorkspaceRoot } from "../../../../local-node/modules/agent-runtime/tools/workspace.js";
import { createWorkspaceProvider } from "../index.js";
import {
  collect,
  errorOf,
  executionOf,
  makeWorkspace,
  openSession,
  removeWorkspace,
  testCall,
  testContext,
  terminalResult,
} from "./fixtures.js";

const SESSION = "s_adapter";
const root = makeWorkspace();

let provider: ToolProvider;
let backgroundProvider: ToolProvider;

beforeAll(async () => {
  writeFileSync(join(root, "readme.txt"), "adapter fixture\n");
  provider = createWorkspaceProvider({ includePython: false });
  await openSession(provider, SESSION, root);
});

afterAll(async () => {
  await provider.closeSession?.(SESSION);
  removeWorkspace(root);
});

function contextFor(readOnly = false) {
  return testContext({ sessionId: SESSION, workspaceRoot: root, readOnly });
}

async function run(
  tool: string,
  input: unknown,
  options: { readOnly?: boolean; workspaceRoot?: string } = {},
) {
  const context = testContext({
    sessionId: SESSION,
    workspaceRoot: options.workspaceRoot ?? root,
    readOnly: options.readOnly,
  });
  return collect(provider.execute(testCall(tool, input, context), context));
}

describe("workspace provider adapter", () => {
  it("returns the existing ToolExecutionResult envelope for a successful call", async () => {
    const events = await run("file.read", { path: "readme.txt" });
    const terminal = terminalResult(events);
    expect(terminal.type).toBe("result");
    if (terminal.type !== "result") throw new Error("unreachable");
    expect(terminal.isError).toBe(false);
    const execution = terminal.result as {
      result: { path: string; content: string; eof: boolean };
      displaySummary: string;
      artifacts: unknown[];
    };
    expect(execution.result).toMatchObject({
      path: "readme.txt",
      content: "adapter fixture\n",
      eof: true,
    });
    expect(execution.displaySummary).toContain("readme.txt");
    expect(Array.isArray(execution.artifacts)).toBe(true);
  });

  it("accepts a model-supplied actionTitle on a workspace tool", async () => {
    const events = await run("file.read", {
      actionTitle: "Read adapter fixture",
      path: "readme.txt",
    });
    const terminal = terminalResult(events);
    expect(terminal.type).toBe("result");
    if (terminal.type !== "result") throw new Error("unreachable");
    expect(terminal.isError).toBe(false);
    const execution = terminal.result as { result: { path: string } };
    expect(execution.result.path).toBe("readme.txt");
  });

  it("reports an unknown tool as a provider-level error", async () => {
    const events = await run("browser.click", { selector: "#a" });
    expect(errorOf(events).code).toBe("TOOL_NOT_FOUND");
  });

  it("rejects invalid arguments with the existing diagnostic", async () => {
    const events = await run("file.read", {});
    const execution = executionOf(events);
    expect(execution.outcome).toBe("failed");
    expect(execution.displaySummary).toContain("Tool input rejected for file.read");
    expect(execution.result).toMatchObject({
      error: expect.stringContaining("path"),
    });
  });

  it("refuses a write tool in a read-only session", async () => {
    const events = await run("file.edit", { file_path: "src/a.ts", old_string: "a", new_string: "b" }, { readOnly: true });
    const execution = executionOf(events);
    expect(execution.outcome).toBe("denied");
    expect(execution.result).toMatchObject({
      code: "READ_ONLY_SESSION",
    });
  });

  it("still allows read tools in a read-only session", async () => {
    const events = await run("file.read", { path: "readme.txt" }, { readOnly: true });
    expect(executionOf(events).outcome).toBeUndefined();
  });

  it("denies a path outside the ensured workspace through the existing sandbox", async () => {
    const events = await run("file.read", { path: "../escape.txt" });
    const execution = executionOf(events);
    expect(execution.outcome).toBe("denied");
    expect(execution.displaySummary).toBe(
      "Path escapes workspace boundary: ../escape.txt",
    );
    expect(execution.result).toMatchObject({
      violation: { requestedPath: "../escape.txt", sessionId: SESSION },
    });
  });

  it("rejects a call whose workspace differs from the ensured scope", async () => {
    const other = makeWorkspace("synax-workspace-provider-other-");
    try {
      const events = await run(
        "file.read",
        { path: "readme.txt" },
        { workspaceRoot: other },
      );
      expect(errorOf(events).code).toBe("WORKSPACE_MISMATCH");
    } finally {
      removeWorkspace(other);
    }
  });

  it("refuses to rebind a session to a second workspace", async () => {
    const other = makeWorkspace("synax-workspace-provider-rebind-");
    try {
      await expect(openSession(provider, SESSION, other)).rejects.toThrow(
        /already bound/,
      );
    } finally {
      removeWorkspace(other);
    }
  });

  it("forgets the session binding and read state on release", async () => {
    const session = "s_adapter_release";
    const other = makeWorkspace("synax-workspace-provider-release-");
    try {
      await openSession(provider, session, other);
      expect(tryGetSessionWorkspaceRoot(session)).toBe(other);
      await provider.closeSession?.(session);
      expect(tryGetSessionWorkspaceRoot(session)).toBeUndefined();
    } finally {
      removeWorkspace(other);
    }
  });

  it("forwards tool progress through the context sink", async () => {
    const updates: unknown[] = [];
    const context = testContext({
      sessionId: SESSION,
      workspaceRoot: root,
      onProgress: (update) => updates.push(update),
    });
    const events = await collect(
      provider.execute(testCall("rg", { query: "adapter" }, context), context),
    );
    expect(executionOf(events).outcome).toBeUndefined();
    expect(updates.length).toBeGreaterThan(0);
    expect(updates[0]).toMatchObject({
      data: expect.objectContaining({ files: expect.any(Number) }),
    });
  });

  it("answers async bash with a task id and starts background bash as a terminal", async () => {
    const events = await run("bash", { command: "echo hi", async: true });
    const execution = executionOf(events);
    expect(execution.result).toMatchObject({ state: "running", async: true });
    expect(String((execution.result as { commandTaskId: string }).commandTaskId)).toMatch(
      /^cmd_/,
    );

    
    
    const started: Array<{ sessionId: string; command: string }> = [];
    const stopped: string[] = [];
    backgroundProvider = createWorkspaceProvider({
      includePython: false,
      background: {
        async start(init) {
          started.push({ sessionId: init.sessionId, command: init.command });
          return { terminalId: "term_bg", pid: 4321 };
        },
        async stop({ handle }) {
          stopped.push(handle.terminalId);
        },
      },
    });
    await openSession(backgroundProvider, SESSION, root);
    const background = await collect(
      backgroundProvider.execute(
        testCall("bash", { command: "npm run dev", background: true }, contextFor()),
        contextFor(),
      ),
    );
    expect(started).toEqual([{ sessionId: SESSION, command: "npm run dev" }]);
    expect(executionOf(background).result).toMatchObject({
      terminalId: "term_bg",
      processId: "term_bg",
      pid: 4321,
      state: "running",
      background: true,
    });

    const taskId = (executionOf(background).result as { commandTaskId: string })
      .commandTaskId;
    const cancelled = await collect(
      backgroundProvider.execute(
        testCall(
          "command.manage",
          { commandTaskId: taskId, action: "cancel", reason: "test stop" },
          contextFor(),
        ),
        contextFor(),
      ),
    );
    expect(stopped).toEqual(["term_bg"]);
    expect(executionOf(cancelled).result).toMatchObject({ state: "settled" });
    await backgroundProvider.closeSession?.(SESSION);
  });
});
