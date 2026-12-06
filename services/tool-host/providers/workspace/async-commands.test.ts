import { afterEach, describe, expect, it, vi } from "vitest";

import type { ToolExecutionInput, ToolExecutionResult } from "../../../local-node/modules/agent-runtime/contracts.js";
import { AsyncCommands, commandLabelOf, commandManageTool } from "./async-commands.js";

const ok = (stdout: string): ToolExecutionResult => ({
  result: { command: "npx vitest run", exitCode: 0, stdout, stderr: "" },
  displaySummary: "done",
  artifacts: [],
});

function manageInput(commandTaskId: string, action: "status" | "wait" | "background" | "cancel"): ToolExecutionInput {
  return {
    sessionId: "s1",
    runId: "r1",
    stepId: null,
    toolCallId: "t1",
    toolId: "command.manage",
    category: "context",
    mutability: "read",
    args: { commandTaskId, action, reason: "checking" },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("async commands", () => {
  it("returns a task id before the command settles and serves its result", async () => {
    const commands = new AsyncCommands();
    let release!: (value: ToolExecutionResult) => void;
    const commandTaskId = commands.start({
      sessionId: "s1",
      runId: "r1",
      command: "npx vitest run",
      execute: () => new Promise((resolve) => { release = resolve; }),
    });
    expect(commandTaskId.startsWith("cmd_")).toBe(true);

    const running = await commands.manage(manageInput(commandTaskId, "status"));
    expect(running.result).toMatchObject({ commandTaskId, state: "running" });

    const waited = commands.manage(manageInput(commandTaskId, "wait"));
    release(ok("tests passed"));
    await expect(waited).resolves.toMatchObject({
      result: { commandTaskId, state: "settled", exitCode: 0 },
    });
  });

  it("reports an unawaited completion to the gateway exactly once", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200 });
    }));
    const completions = () =>
      calls.filter((call) => call.url.endsWith("/gateway/command-completed"));
    const commands = new AsyncCommands({ url: "http://gateway", token: "secret" });
    const commandTaskId = commands.start({
      sessionId: "s1",
      runId: "r1",
      command: "npx vitest run",
      execute: async () => ok("line one\nline two"),
    });
    await vi.waitFor(() => expect(completions()).toHaveLength(1));
    const bodies = completions().map((call) => call.body);
    expect(bodies[0]).toMatchObject({
      sessionId: "s1",
      commandTaskId,
      status: "completed",
      exitCode: 0,
    });
    expect(String((bodies[0] as { outputTail: string }).outputTail)).toContain("line two");
  });

  it("does not report a completion the model already waited for", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response("{}", { status: 200 });
    }));
    const commands = new AsyncCommands({ url: "http://gateway", token: "secret" });
    const commandTaskId = commands.start({
      sessionId: "s1",
      runId: "r1",
      command: "npm test",
      execute: async () => ok("passed"),
    });
    await commands.manage(manageInput(commandTaskId, "wait"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    
    
    expect(urls.filter((url) => url.endsWith("/gateway/command-completed"))).toEqual([]);
  });

  it("announces an async command task so the session's process list can show it", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200 });
    }));
    const commands = new AsyncCommands({ url: "http://gateway", token: "secret" });
    const commandTaskId = commands.start({
      sessionId: "s1",
      runId: "r1",
      command: "sleep 30",
      execute: async () => ok("done"),
    });
    await vi.waitFor(() =>
      expect(calls.map((call) => call.url)).toContain("http://gateway/gateway/async-command/start"),
    );
    expect(calls.find((call) => call.url.endsWith("/gateway/async-command/start"))?.body)
      .toMatchObject({ sessionId: "s1", commandTaskId, command: "sleep 30" });
    await vi.waitFor(() =>
      expect(calls.map((call) => call.url)).toContain("http://gateway/gateway/async-command/settle"),
    );
    expect(calls.find((call) => call.url.endsWith("/gateway/async-command/settle"))?.body)
      .toMatchObject({ sessionId: "s1", commandTaskId, exitCode: 0 });
  });

  it("cancels a running task through command.manage", async () => {
    const commands = new AsyncCommands();
    const commandTaskId = commands.start({
      sessionId: "s1",
      runId: "r1",
      command: "sleep 100",
      execute: (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    });
    const cancelled = await commands.manage(manageInput(commandTaskId, "cancel"));
    expect(cancelled.result).toMatchObject({ commandTaskId, state: "settled", error: "aborted" });
  });

  it("releases a session's tasks and rejects an unknown id", async () => {
    const commands = new AsyncCommands();
    commands.start({
      sessionId: "s1",
      runId: "r1",
      command: "sleep 100",
      execute: (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("released")), { once: true });
        }),
    });
    commands.releaseSession("s1");
    await expect(commands.manage(manageInput("cmd_missing", "status"))).rejects.toThrow(
      "does not belong to this session",
    );
  });

  it("keeps a background task running until it is cancelled and lists it", async () => {
    const commands = new AsyncCommands();
    const stopped: string[] = [];
    const commandTaskId = commands.startBackground({
      sessionId: "s1",
      runId: "r1",
      command: "npm run dev",
      terminalId: "term_bg",
      pid: 999,
      stop: async () => {
        stopped.push("term_bg");
      },
    });

    const running = await commands.manage(manageInput(commandTaskId, "status"));
    expect(running.result).toMatchObject({
      commandTaskId,
      state: "running",
      mode: "background",
      terminalId: "term_bg",
      pid: 999,
    });

    const list = commands.list("s1");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: commandTaskId,
      mode: "background",
      state: "running",
      terminalId: "term_bg",
    });
    expect(JSON.parse(JSON.stringify(list))).toEqual(list);

    const cancelled = await commands.manage(manageInput(commandTaskId, "cancel"));
    expect(stopped).toEqual(["term_bg"]);
    expect(cancelled.result).toMatchObject({ commandTaskId, state: "settled" });
    expect(commands.list("s1")[0]?.state).toBe("settled");
    
    expect(commands.list("s2")).toEqual([]);
  });

  it("stops a released session's background service", async () => {
    const commands = new AsyncCommands();
    const stopped: string[] = [];
    commands.startBackground({
      sessionId: "s1",
      runId: "r1",
      command: "npm run dev",
      terminalId: "term_bg",
      pid: 1,
      stop: async () => {
        stopped.push("term_bg");
      },
    });
    commands.releaseSession("s1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stopped).toEqual(["term_bg"]);
    expect(commands.list("s1")).toEqual([]);
  });

  it("declares command.manage as a read-only task tool", () => {
    const tool = commandManageTool(new AsyncCommands());
    expect(tool.id).toBe("command.manage");
    expect(tool.mutability).toBe("read");
    expect(tool.inputSchema?.safeParse({ commandTaskId: "c", action: "wait", reason: "r" }).success).toBe(true);
  });

  
  
  it("labels a task by the command, argv, source or script it was given", () => {
    expect(commandLabelOf({ command: "npm test" })).toBe("npm test");
    expect(commandLabelOf({ argv: ["npx", "vitest", "run"] })).toBe("npx vitest run");
    expect(commandLabelOf({ language: "python", source: ["import os", "print(1)"] })).toBe("import os");
    expect(commandLabelOf({ code: "\n  print(6 * 7)" })).toBe("print(6 * 7)");
    expect(commandLabelOf({ scriptId: "script-1" })).toBe("script script-1");
    expect(commandLabelOf({})).toBe("");
  });
});
