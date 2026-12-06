import { randomBytes } from "node:crypto";
import os from "node:os";
import { realpathSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalManager } from "../../infrastructure/terminals/terminal-manager.js";
import { TerminalUseService, type TerminalUseCaller } from "./session-service.js";

const caller: TerminalUseCaller = {
  sessionId: "chat-integration",
  projectId: "terminal-use-integration",
  workDir: os.tmpdir(),
  rootId: "primary",
};
let service: TerminalUseService;
const opened: string[] = [];

beforeEach(() => {
  
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_STREAM", "");
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_SOCKET", "");
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", "");
  service = new TerminalUseService({ manager: terminalManager, newSessionId: () => `tu_${randomBytes(6).toString("hex")}` });
});
afterEach(async () => {
  for (const sessionId of opened.splice(0)) await service.close(caller, sessionId).catch(() => {});
  await terminalManager.shutdown();
  vi.unstubAllEnvs();
});

async function track<T extends { sessionId: string }>(promise: Promise<T>): Promise<T> {
  const view = await promise;
  opened.push(view.sessionId);
  return view;
}


async function openLocalShell() {
  const view = await track(service.open(caller, { transport: "local-shell" }));
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await service.info(caller, view.sessionId)).state !== "starting") return view;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The login shell produced no output.");
}

describe.skipIf(process.platform === "win32")("terminal-use with the real TerminalManager", () => {
  it("keeps cwd across sentinel runs and reports real exit codes", async () => {
    const view = await openLocalShell();
    expect(view).toMatchObject({ transport: "local-shell", drivability: "structured", leaseOwner: "none", capabilities: { sentinel: true } });
    const cd = await service.run(caller, view.sessionId, { command: "cd /tmp" });
    expect(cd).toMatchObject({ exitCode: 0, evidence: "sentinel", timedOut: false, interrupted: false });
    const pwd = await service.run(caller, view.sessionId, { command: "pwd" });
    expect(pwd.exitCode).toBe(0);
    expect(pwd.output.trim()).toBe("/tmp");
    const failed = await service.run(caller, view.sessionId, { command: "false" });
    expect(failed).toMatchObject({ exitCode: 1, evidence: "sentinel" });
    const echoed = await service.run(caller, view.sessionId, { command: "echo hello world" });
    expect(echoed).toMatchObject({ exitCode: 0, output: "hello world" });
    expect((await service.info(caller, view.sessionId)).lastCommand).toMatchObject({ command: "echo hello world", exitCode: 0 });
    
    expect((await service.info(caller, view.sessionId)).state).toBe("live");
    expect(await service.wait(caller, view.sessionId, { until: { idleMs: 800 }, timeoutMs: 5_000 })).toMatchObject({ matched: true, state: "idle" });
  }, 30_000);

  it("runs quoted and multi-line commands through eval with their exit code", async () => {
    await openLocalShell();
    const quoted = await service.run(caller, opened[0], { command: `printf '%s\\n' "it's" && echo "two\nlines"` });
    expect(quoted.exitCode).toBe(0);
    expect(quoted.output).toBe("it's\ntwo\nlines");
    const code = await service.run(caller, opened[0], { command: "sh -c 'exit 7'" });
    expect(code).toMatchObject({ exitCode: 7, evidence: "sentinel", output: "" });
  }, 30_000);

  it("a run whose output exceeds the read window still reports the sentinel's exit code", async () => {
    await openLocalShell();
    
    
    const printed = await service.run(caller, opened[0], {
      command: "( for i in $(seq 1 600); do echo line$i; done; exit 3 )",
    });
    expect(printed).toMatchObject({ exitCode: 3, evidence: "sentinel", timedOut: false, interrupted: false, truncated: true });
    expect(printed.note).toBeUndefined();
    
    
    expect(printed.output.startsWith("line1\n")).toBe(true);
    expect(printed.output).not.toContain("line600");
    expect(printed.output).not.toContain("\x1e");
    
    const pwd = await service.run(caller, opened[0], { command: "pwd" });
    expect(pwd).toMatchObject({ exitCode: 0, evidence: "sentinel", truncated: false });
    
    expect(pwd.output.trim()).toBe(realpathSync(os.tmpdir()));
  }, 30_000);

  it("a program session reports exitCode null with evidence idle", async () => {
    const view = await track(service.open(caller, { transport: "program", argv: ["cat"] }));
    expect(view).toMatchObject({ transport: "program", drivability: "interactive", capabilities: { sentinel: false } });
    const result = await service.run(caller, view.sessionId, { command: "hello" });
    expect(result).toMatchObject({ exitCode: null, evidence: "idle", timedOut: false, interrupted: false });
    expect(result.output.trim()).toBe("hello");
    expect(result.note).toMatch(/cannot report an exit code/i);
    const read = await service.read(caller, view.sessionId, { cursor: 0 });
    expect(read.lines.join("\n")).toContain("hello");
  }, 30_000);

  it("interrupt settles a running command with exitCode null and leaves the shell usable", async () => {
    const view = await openLocalShell();
    const running = service.run(caller, view.sessionId, { command: "sleep 30", timeoutMs: 20_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await service.interrupt(caller, view.sessionId)).toEqual({ ok: true });
    expect(await running).toMatchObject({ exitCode: null, interrupted: true, timedOut: false });
    const after = await service.run(caller, view.sessionId, { command: "echo still-here" });
    expect(after).toMatchObject({ exitCode: 0, output: "still-here" });
  }, 30_000);

  it("a human keystroke takes the lease and denies the agent until release", async () => {
    const view = await openLocalShell();
    
    terminalManager.write(view.terminalId, "\n", "human-req-0002", false, "human");
    expect(await service.write(caller, view.sessionId, { data: "pwd\n" })).toEqual({ ok: false, denied: { reason: "lease-held-by-human" } });
    expect((await service.info(caller, view.sessionId)).leaseOwner).toBe("human");
    service.lease({ sessionId: null, projectId: caller.projectId }, view.sessionId, "release");
    expect(await service.run(caller, view.sessionId, { command: "pwd" })).toMatchObject({ exitCode: 0 });
  }, 30_000);
});
