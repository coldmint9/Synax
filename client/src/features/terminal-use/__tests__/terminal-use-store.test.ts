import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const list = vi.fn();
const get = vi.fn();
const read = vi.fn();
const lease = vi.fn();

vi.mock("../../../adapters/transport/terminalUse", () => ({
  terminalUseApi: { list, get, read, lease },
}));

const {
  EMPTY_TERMINAL_SESSION,
  TERMINAL_TAIL_LINES,
  loadTerminalProject,
  refreshTerminalSession,
  resetTerminalUseStore,
  subscribeTerminalProject,
  subscribeTerminalSession,
  terminalProjectSessions,
  terminalSessionSnapshot,
} = await import("../terminal-use-store");

const row = (over: Record<string, unknown> = {}) => ({
  sessionId: "tu_1",
  terminalId: "pty_1",
  ownerSessionId: "chat-1",
  title: "ops@web-01",
  transport: "ssh",
  state: "live",
  leaseOwner: "agent",
  idleMs: 10,
  ...over,
});

const view = (over: Record<string, unknown> = {}) => ({
  sessionId: "tu_1",
  projectId: "p1",
  rootId: "p1",
  ownerSessionId: "chat-1",
  transport: "ssh",
  drivability: "structured",
  title: "ops@web-01",
  subtitle: "ssh · 10.0.8.12",
  terminalId: "pty_1",
  state: "live",
  leaseOwner: "agent",
  cursor: 0,
  idleMs: 10,
  capabilities: {
    tty: true,
    resize: true,
    sentinel: true,
    promptHints: [],
    secretSinks: ["stdin"],
    multiplex: true,
  },
  createdAt: "2026-11-25T00:00:00.000Z",
  ...over,
});

beforeEach(() => {
  resetTerminalUseStore();
  list.mockReset();
  get.mockReset();
  read.mockReset();
  lease.mockReset();
});

afterEach(() => {
  resetTerminalUseStore();
});

describe("terminal-use store", () => {
  it("keeps the list snapshot's identity when a poll changes nothing", async () => {
    list.mockResolvedValue({ sessions: [row()] });
    const listener = vi.fn();
    const off = subscribeTerminalProject("p1", listener);
    await loadTerminalProject("p1");
    const first = terminalProjectSessions("p1");
    await loadTerminalProject("p1");
    expect(terminalProjectSessions("p1")).toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });

  it("publishes a new list when a lease or state moves", async () => {
    list.mockResolvedValueOnce({ sessions: [row()] });
    const listener = vi.fn();
    const off = subscribeTerminalProject("p1", listener);
    await loadTerminalProject("p1");
    list.mockResolvedValueOnce({ sessions: [row({ leaseOwner: "human" })] });
    await loadTerminalProject("p1");
    expect(terminalProjectSessions("p1")[0]?.leaseOwner).toBe("human");
    expect(listener).toHaveBeenCalledTimes(2);
    off();
  });

  it("keeps frames in memory only: they accumulate per session and reset on rotation", async () => {
    const snapshot = terminalSessionSnapshot("tu_1");
    expect(snapshot).toBe(EMPTY_TERMINAL_SESSION);
    const listener = vi.fn();
    const off = subscribeTerminalSession("tu_1", listener);
    get.mockResolvedValue(view());
    read.mockResolvedValueOnce({ lines: ["one"], cursor: 3, state: "live", idleMs: 0, truncated: false });
    await refreshTerminalSession("p1", "tu_1");
    expect(terminalSessionSnapshot("tu_1").lines).toEqual(["one"]);

    read.mockResolvedValueOnce({ lines: ["two"], cursor: 5, state: "live", idleMs: 0, truncated: false });
    await refreshTerminalSession("p1", "tu_1");
    expect(terminalSessionSnapshot("tu_1").lines).toEqual(["one", "two"]);
    
    expect(read).toHaveBeenLastCalledWith("p1", "tu_1", { cursor: 3, limit: 200 });

    
    read.mockResolvedValueOnce({ lines: ["fresh"], cursor: 9, state: "live", idleMs: 0, truncated: false, reset: true });
    await refreshTerminalSession("p1", "tu_1");
    expect(terminalSessionSnapshot("tu_1").lines).toEqual(["fresh"]);
    off();
  });

  it("bounds the tail so a chatty session cannot grow it without limit", async () => {
    const off = subscribeTerminalSession("tu_1", vi.fn());
    get.mockResolvedValue(view());
    read.mockResolvedValueOnce({
      lines: Array.from({ length: TERMINAL_TAIL_LINES }, (_, index) => `old-${index}`),
      cursor: 1,
      state: "live",
      idleMs: 0,
      truncated: false,
    });
    await refreshTerminalSession("p1", "tu_1");
    read.mockResolvedValueOnce({ lines: ["newest"], cursor: 2, state: "live", idleMs: 0, truncated: false });
    await refreshTerminalSession("p1", "tu_1");
    const lines = terminalSessionSnapshot("tu_1").lines;
    expect(lines).toHaveLength(TERMINAL_TAIL_LINES);
    expect(lines[lines.length - 1]).toBe("newest");
    off();
  });

  it("reports a failed read without losing the frames it already holds", async () => {
    const off = subscribeTerminalSession("tu_1", vi.fn());
    get.mockResolvedValue(view());
    read.mockResolvedValueOnce({ lines: ["kept"], cursor: 3, state: "live", idleMs: 0, truncated: false });
    await refreshTerminalSession("p1", "tu_1");
    get.mockRejectedValueOnce(new Error("SESSION_NOT_FOUND"));
    await refreshTerminalSession("p1", "tu_1");
    expect(terminalSessionSnapshot("tu_1")).toMatchObject({ error: "SESSION_NOT_FOUND" });
    expect(terminalSessionSnapshot("tu_1").lines).toEqual(["kept"]);
    off();
  });
});
