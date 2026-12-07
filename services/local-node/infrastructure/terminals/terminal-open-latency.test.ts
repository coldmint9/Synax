import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalManager } from "./terminal-manager.js";

const mocks = vi.hoisted(() => ({
  listTerminalHistory: vi.fn(),
  historyCommandGlobal: vi.fn(),
}));
vi.mock("../../modules/agent-runtime/sidecar/runtime-facade.js", () => ({
  runtimeFacade: {
    listTerminalHistory: mocks.listTerminalHistory,
    historyCommandGlobal: mocks.historyCommandGlobal,
  },
}));


const projectId = "ws_terminal_open_latency";
const shells: Array<{ id: string }> = [];

function appendedRecords(call: unknown) {
  const command = call as {
    operation: string;
    payload: { objects: Array<{ value: { id: string; requestKey?: string; outputTail?: string } }> };
  };
  return command.operation === "append_entities" ? command.payload.objects.map(object => object.value) : [];
}

function open(requestKey: string, command?: string) {
  return terminalManager.create({
    projectId,
    rootId: "primary",
    cwd: os.tmpdir(),
    kind: command ? "service" : "terminal",
    title: requestKey,
    requestKey,
    shell: "/bin/sh",
    shellArgs: command ? ["-c", command] : [],
    ...(command ? { command } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_SOCKET", "/tmp/terminal-open-latency.sock");
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", "terminal-open-latency-token");
  mocks.historyCommandGlobal.mockResolvedValue(undefined);
});
afterEach(async () => {
  for (const shell of shells.splice(0))
    await terminalManager.stop(shell.id).catch(() => {});
  vi.unstubAllEnvs();
});

describe("terminal open latency", () => {
  it("does not replay the project's terminal history", async () => {
    mocks.listTerminalHistory.mockRejectedValue(
      new Error("history must not be read to open a terminal"),
    );

    const opened = await open("open-without-history-1");

    expect(opened.state).toBe("active");
    expect(mocks.listTerminalHistory).not.toHaveBeenCalled();
    shells.push({ id: opened.id });
  });

  it("returns before the durable snapshot settles", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    mocks.historyCommandGlobal.mockReturnValueOnce(pending);
    try {
      const started = Date.now();
      const opened = await open("open-before-persist-1");
      shells.push({ id: opened.id });
      expect(opened.state).toBe("active");
      expect(Date.now() - started).toBeLessThan(3000);
      await vi.waitFor(() => expect(mocks.historyCommandGlobal).toHaveBeenCalled());
    } finally {
      release();
    }
  });

  it("writes one record per terminal and no scrollback, however much it prints", async () => {
    const requestKey = "open-record-only-1";
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    mocks.historyCommandGlobal.mockImplementation(async call => {
      if (appendedRecords(call).some(value => value.requestKey === requestKey)) await pending;
    });
    try {
      const opened = await open(requestKey, "while true; do echo tick; sleep 0.01; done");
      shells.push({ id: opened.id });
      const appends = () => mocks.historyCommandGlobal.mock.calls.flatMap(([call]) =>
        appendedRecords(call).filter(value => value.id === opened.id));
      await vi.waitFor(() => {
        expect(appends()).toHaveLength(1);
        expect(terminalManager.snapshot(opened.id).data).toContain("tick");
      }, { timeout: 3000 });
      const sequence = terminalManager.snapshot(opened.id).sequence;
      await vi.waitFor(() => {
        expect(terminalManager.snapshot(opened.id).sequence).toBeGreaterThan(sequence + 30);
      }, { timeout: 3000 });
      release();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(appends()).toEqual([expect.objectContaining({ outputTail: "" })]);
    } finally {
      release();
    }
  });
});
