import path from "node:path";
import os from "node:os";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsMocks = vi.hoisted(() => ({
  lstatSync: vi.fn(() => {
    throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
  }),
}));

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  lstatSync: fsMocks.lstatSync,
}));

import { RustRuntimeSupervisor } from "./rust-sidecar.js";

const roots: Array<{ root: string; supervisor: RustRuntimeSupervisor }> = [];
afterEach(async () => {
  for (const { root, supervisor } of roots.splice(0)) {
    await supervisor.stop().catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
});

describe.skipIf(process.platform !== "win32")("Windows runtime endpoints", () => {
  it("does not lstat a live named pipe after READY", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "synax-supervisor-win-"));
    const fixture = path.join(root, "child.cjs");
    writeFileSync(fixture, `
      process.stdin.resume();
      console.log("SYNAX_RUNTIME_READY:" + JSON.stringify({
        type: "runtime_ready", protocol: "synax.runtime.v2", pid: process.pid,
        port: 34567, providerPort: 34568, socket: process.env.SYNAX_RUNTIME_SIDECAR_SOCKET,
        capabilities: ["append_receipts"],
      }));
      setInterval(() => {}, 1000);
    `);
    const supervisor = new RustRuntimeSupervisor({
      binaryPath: process.execPath,
      args: [fixture],
      dataRoot: root,
      probe: async () => {},
      startTimeoutMs: 2000,
      stopTimeoutMs: 50,
    });
    roots.push({ root, supervisor });

    await expect(supervisor.start()).resolves.toBeUndefined();
    expect(fsMocks.lstatSync).not.toHaveBeenCalled();
  });
});
