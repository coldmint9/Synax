import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeCellRegistry } from "./cells.js";
import { CODE_CELL_LIMITS, type CodeResult } from "./contracts.js";

const finished: CodeResult = {
  status: "completed",
  value: 1,
  stdout: "",
  truncated: false,
  queueWaitMs: 0,
  durationMs: 1,
};

afterEach(() => vi.useRealTimers());

describe("CodeCellRegistry", () => {
  it("caps cells per session", () => {
    const registry = new CodeCellRegistry();
    expect(registry.register({ sessionId: "s1" })).toBeTruthy();
    expect(registry.register({ sessionId: "s1" })).toBeTruthy();
    expect(registry.register({ sessionId: "s1" })).toBeUndefined();
    
    expect(registry.register({ sessionId: "s2" })).toBeTruthy();
  });

  it("answers running first, then the same result a retried wait reads", async () => {
    const registry = new CodeCellRegistry();
    const cell = registry.register({ sessionId: "s1" })!;
    const running = await registry.wait("s1", cell.id, 10);
    expect(running).toMatchObject({ state: "running", cellId: cell.id });
    setTimeout(() => registry.settle(cell, finished), 20);
    const final = await registry.wait("s1", cell.id, 1000);
    expect(final).toMatchObject({ status: "completed", value: 1 });
    
    expect(await registry.wait("s1", cell.id, 1)).toMatchObject({ value: 1 });
    expect(registry.snapshot().cells).toBe(0);
  });

  it("refuses another session's cell", async () => {
    const registry = new CodeCellRegistry();
    const cell = registry.register({ sessionId: "s1" })!;
    await expect(registry.wait("s2", cell.id)).rejects.toThrow(/another session/);
    await expect(registry.wait("s1", "cell-missing")).rejects.toThrow(/Unknown Code Mode cell/);
  });

  it("cancels a session's cells when the session ends", () => {
    const registry = new CodeCellRegistry();
    const cell = registry.register({ sessionId: "s1" })!;
    const cancel = vi.fn();
    cell.bindCancel(cancel);
    registry.disposeSession("s1");
    expect(cancel).toHaveBeenCalledWith("The session ended.");
  });

  it("cancels a cell at its TTL", () => {
    vi.useFakeTimers();
    const registry = new CodeCellRegistry();
    const cell = registry.register({ sessionId: "s1" })!;
    const cancel = vi.fn();
    cell.bindCancel(cancel);
    vi.advanceTimersByTime(CODE_CELL_LIMITS.ttlMs + 1);
    expect(cancel).toHaveBeenCalledWith(expect.stringContaining("exceeded"));
  });
});
