import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let dir = "";
const original = process.env.SYNAX_MCP_PREFETCH_STATE_DIR;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-mcp-prefetch-state-"));
  process.env.SYNAX_MCP_PREFETCH_STATE_DIR = dir;
  vi.resetModules();
});

afterEach(() => {
  delete process.env.SYNAX_MCP_PREFETCH_STATE_DIR;
  if (original !== undefined) process.env.SYNAX_MCP_PREFETCH_STATE_DIR = original;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("builtin prefetch state", () => {
  it("persists ready across processes and module reloads", async () => {
    const first = await import("./builtin-mcp-prefetch-state.js");
    first.setBuiltinPrefetchState("builtin-serena", {
      status: "ready",
      package: "serena-agent==2.1.0",
      pid: process.pid,
      startedAt: 1,
      finishedAt: 2,
    });
    vi.resetModules();
    const second = await import("./builtin-mcp-prefetch-state.js");
    expect(second.builtinPrefetchState("builtin-serena")).toMatchObject({
      status: "ready",
      package: "serena-agent==2.1.0",
    });
  });

  it("keeps a recent install from another process pending", async () => {
    fs.writeFileSync(
      path.join(dir, "builtin-serena.json"),
      JSON.stringify({
        status: "pending",
        package: "serena-agent==2.1.0",
        pid: process.pid + 1,
        startedAt: Date.now(),
      }),
    );
    const state = await import("./builtin-mcp-prefetch-state.js");
    expect(state.builtinPrefetchState("builtin-serena")).toMatchObject({
      status: "pending",
      pid: process.pid + 1,
    });
  });

  it("treats an old pending install as failed", async () => {
    fs.writeFileSync(
      path.join(dir, "builtin-serena.json"),
      JSON.stringify({
        status: "pending",
        package: "serena-agent==2.1.0",
        pid: process.pid,
        startedAt: Date.now() - 21 * 60_000,
      }),
    );
    const state = await import("./builtin-mcp-prefetch-state.js");
    expect(state.builtinPrefetchState("builtin-serena")).toMatchObject({
      status: "failed",
      error: expect.stringContaining("did not finish"),
    });
  });
});
