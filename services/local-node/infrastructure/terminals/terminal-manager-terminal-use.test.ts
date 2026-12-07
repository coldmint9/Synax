import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalManager } from "./terminal-manager.js";

let requests = 0;
const requestId = () => `terminal-use-${++requests}`.padEnd(12, "0");

beforeEach(() => {
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_STREAM", "authoritative");
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_SOCKET", "");
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", "");
});
afterEach(async () => {
  await terminalManager.shutdown();
  vi.unstubAllEnvs();
});


async function openCat() {
  const terminal = await terminalManager.create({
    projectId: "terminal-use-test", rootId: "primary", cwd: os.tmpdir(), kind: "service", title: "cat",
    shell: "/bin/sh", shellArgs: ["-c", "stty -echo && printf 'cat-available\\n' && exec cat"],
  });
  await vi.waitFor(() => expect(terminalManager.snapshot(terminal.id).data).toContain("cat-available"));
  return terminal;
}

describe.skipIf(process.platform === "win32")("terminal use primitives", () => {
  it("reads only frames after the cursor, without duplicates", async () => {
    const terminal = await openCat();
    let wait = terminalManager.waitFor(terminal.id, { pattern: "alpha" }, 5000);
    terminalManager.write(terminal.id, "alpha\n", requestId());
    expect((await wait).matched).toBe(true);
    const first = terminalManager.read(terminal.id, 0);
    expect(first.lines.join("\n")).toContain("alpha");
    expect(first.truncated).toBe(false);

    wait = terminalManager.waitFor(terminal.id, { pattern: "beta" }, 5000);
    terminalManager.write(terminal.id, "beta\n", requestId());
    expect((await wait).matched).toBe(true);
    const second = terminalManager.read(terminal.id, first.cursor);
    expect(second.cursor).toBeGreaterThan(first.cursor);
    expect(second.lines.join("\n")).toContain("beta");
    expect(second.lines.join("\n")).not.toContain("alpha");

    expect(terminalManager.read(terminal.id, second.cursor)).toEqual({
      lines: [], cursor: second.cursor, truncated: false,
    });
  });

  it("returns the snapshot tail marked truncated for a cursor outside the window", async () => {
    const terminal = await openCat();
    const wait = terminalManager.waitFor(terminal.id, { pattern: "gamma" }, 5000);
    terminalManager.write(terminal.id, "gamma\n", requestId());
    await wait;
    const result = terminalManager.read(terminal.id, 10_000, { lines: 1, bytes: 1024 });
    expect(result.reset).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.lines.length).toBeLessThanOrEqual(1);
    expect(result.cursor).toBe(terminalManager.snapshot(terminal.id).sequence);
  });

  it("waits for idle output", async () => {
    const terminal = await openCat();
    const result = await terminalManager.waitFor(terminal.id, { idleMs: 100 }, 5000);
    expect(result).toMatchObject({ matched: true, state: "idle" });
    expect(result.idleMs).toBeGreaterThanOrEqual(100);
  });

  it("waits for a pattern in new output", async () => {
    const terminal = await openCat();
    const wait = terminalManager.waitFor(terminal.id, { pattern: "ready\\s*$" }, 5000);
    terminalManager.write(terminal.id, "ready\n", requestId());
    const result = await wait;
    expect(result.matched).toBe(true);
    expect(result.state).toBe("live");
    expect(result.output).toContain("ready");
    expect(result.cursor).toBe(terminalManager.snapshot(terminal.id).sequence);
  });

  it("waits for the session to exit", async () => {
    const terminal = await terminalManager.create({
      projectId: "terminal-use-test", rootId: "primary", cwd: os.tmpdir(), kind: "service", title: "exit",
      shell: "/bin/sh", shellArgs: ["-c", "sleep 0.2; exit 3"],
    });
    const result = await terminalManager.waitFor(terminal.id, { exit: true }, 5000);
    expect(result).toMatchObject({ matched: true, state: "exited" });
  });

  it("resolves unmatched instead of throwing on timeout", async () => {
    const terminal = await openCat();
    const result = await terminalManager.waitFor(terminal.id, { pattern: "never-printed" }, 100);
    expect(result.matched).toBe(false);
    expect(result.state).toBe("live");
  });

  it("lets a human take the lease and refuses agent writes until release", async () => {
    const terminal = await openCat();
    expect(terminalManager.leaseOf(terminal.id)).toBeNull();
    terminalManager.write(terminal.id, "agent\n", requestId());

    terminalManager.write(terminal.id, "human\n", requestId(), false, "human");
    expect(terminalManager.leaseOf(terminal.id)?.owner).toBe("human");
    let denied: unknown;
    try {
      terminalManager.write(terminal.id, "agent again\n", requestId(), false, "agent");
    } catch (error) {
      denied = error;
    }
    expect(denied).toMatchObject({ code: "LEASE_HELD_BY_HUMAN" });

    terminalManager.setLeaseOwner(terminal.id, "agent");
    expect(terminalManager.leaseOf(terminal.id)).toMatchObject({ owner: "agent" });
    const wait = terminalManager.waitFor(terminal.id, { pattern: "released" }, 5000);
    expect(() => terminalManager.write(terminal.id, "released\n", requestId(), false, "agent")).not.toThrow();
    expect((await wait).matched).toBe(true);
  });
});
