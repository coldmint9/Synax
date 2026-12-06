import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSidecarDiagnostics } from "./sidecar-diagnostics.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidecar-diagnostics-"));
  dirs.push(dir);
  return dir;
}

function readAll(dir: string): string {
  return fs.readdirSync(dir)
    .filter(name => name.startsWith("server-stderr-"))
    .map(name => fs.readFileSync(path.join(dir, name), "utf8"))
    .join("");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("sidecar-diagnostics", () => {
  it("creates the log directory and writes lifecycle events", () => {
    const logDir = path.join(tempDir(), "logs");
    const diagnostics = createSidecarDiagnostics(logDir);

    diagnostics.record("sidecar.exit", { code: 1, generation: 3 });
    diagnostics.close();

    const text = readAll(logDir);
    expect(text).toContain("sidecar.exit");
    expect(text).toContain('"code":1');
    expect(text).toContain('"generation":3');
  });

  it("mirrors backend stderr into the same daily file", async () => {
    const logDir = tempDir();
    const diagnostics = createSidecarDiagnostics(logDir);
    const stderr = new EventEmitter();

    diagnostics.attachStderr(stderr);
    stderr.emit("data", Buffer.from("TypeError: cannot read properties of undefined\n"));

    await vi.waitFor(() => {
      expect(readAll(logDir)).toContain("TypeError: cannot read properties of undefined");
    });
    diagnostics.close();
  });

  it("stops mirroring once the byte budget is spent", async () => {
    const logDir = tempDir();
    const diagnostics = createSidecarDiagnostics(logDir, 1024);
    const stderr = new EventEmitter();

    diagnostics.attachStderr(stderr);
    stderr.emit("data", Buffer.alloc(2048, 0x61));

    await vi.waitFor(() => {
      expect(readAll(logDir)).toContain("stderr truncated");
    });
    diagnostics.close();
  });

  it("survives a log directory that cannot be created", () => {
    const diagnostics = createSidecarDiagnostics(path.join(tempDir(), "logs", "\0bad"));

    expect(() => diagnostics.record("sidecar.exit", { code: 0 })).not.toThrow();
    diagnostics.close();
  });
});
