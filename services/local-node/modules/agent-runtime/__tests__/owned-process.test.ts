import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnOwnedProcess } from "../owned-process.js";
import { runCommand, runShellCommand, terminateOwnedCommands } from "../tools/exec-async.js";

const leases = vi.hoisted(() => ({ wait: vi.fn(async (_id: string) => {}) }));
vi.mock("../process-ownership.js", async (original) => ({
  ...await original<typeof import("../process-ownership.js")>(),
  waitForAuthoritativeLease: leases.wait,
}));

const children: ChildProcess[] = [];
const descendantPids: number[] = [];
const directories: string[] = [];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function directory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-owned-"));
  directories.push(dir);
  return dir;
}
function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function processes() {
  return execFileSync("ps", ["-axo", "pid=,ppid=,args="], { encoding: "utf8" })
    .trim().split("\n").map((line) => {
      const [, pid, parent, command] = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/)!;
      return { pid: Number(pid), parent: Number(parent), command };
    });
}
function owned(command: string, args: string[], options = {}) {
  const child = spawnOwnedProcess(command, args, options);
  children.push(child);
  return child;
}

beforeEach(() => leases.wait.mockResolvedValue(undefined));
afterEach(async () => {
  for (const pid of descendantPids.splice(0)) {
    try { process.kill(pid, "SIGKILL"); } catch {  }
  }
  await Promise.all(children.splice(0).map(async (child) => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    const closed = once(child, "close");
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    await closed;
  }));
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("shared POSIX command supervision", () => {
  it("shares one ownership registration for syntax validation and command execution", async () => {
    const count = leases.wait.mock.calls.length;
    const result = await runCommand("/bin/bash", ["-o", "pipefail", "-c", "cat; printf done"], {
      validateBash: true, stdin: "input\n", timeoutMs: 5000,
    });
    expect(result).toMatchObject({ status: 0, stdout: "input\ndone", syntaxError: false });
    expect(leases.wait.mock.calls.length - count).toBe(1);
    expect(result.timings?.totalMs).toBeGreaterThanOrEqual(result.timings?.processMs ?? 0);
  });

  it("fails with the missing workspace directory instead of a bare spawn ENOENT", async () => {
    
    const cwd = path.join(directory(), "pruned-worktree");
    const result = await runCommand("/bin/bash", ["-o", "pipefail", "-c", "printf hi"], { cwd });
    expect(result.status).toBeNull();
    expect(result.error).toMatchObject({ code: "WORKSPACE_UNAVAILABLE", path: cwd });
    expect(result.error?.message).toContain(cwd);
    expect(result.error?.message).not.toBe("spawn /bin/sh ENOENT");
  });

  it("refuses a working directory that is a file before starting a process", () => {
    const file = path.join(directory(), "workspace-file");
    fs.writeFileSync(file, "x");
    let thrown: NodeJS.ErrnoException | undefined;
    try {
      spawnOwnedProcess(process.execPath, ["-e", ""], { cwd: file });
    } catch (error) {
      thrown = error as NodeJS.ErrnoException;
    }
    expect(thrown).toMatchObject({ code: "WORKSPACE_UNAVAILABLE", path: file });
    expect(thrown?.message).toContain("is not a directory");
  });

  it("rejects late syntax errors before any earlier side effect and does not announce startup", async () => {
    const cwd = directory();
    const onStarted = vi.fn();
    const result = await runCommand("/bin/bash", ["-o", "pipefail", "-c", "touch marker\nif then"], {
      cwd, validateBash: true, onStarted, timeoutMs: 5000,
    });
    expect(result).toMatchObject({ status: 2, syntaxError: true });
    expect(fs.existsSync(path.join(cwd, "marker"))).toBe(false);
    expect(onStarted).not.toHaveBeenCalled();
  });

  it("keeps valid-command exit code 2 distinct from a syntax failure", async () => {
    const onStarted = vi.fn();
    const result = await runCommand("/bin/bash", ["-o", "pipefail", "-c", "printf ok; exit 2"], {
      validateBash: true, onStarted, timeoutMs: 5000,
    });
    expect(result).toMatchObject({ status: 2, stdout: "ok", syntaxError: false });
    expect(onStarted).toHaveBeenCalledOnce();
  });

  it("cancels during registration without validating or executing the command", async () => {
    let release!: () => void;
    leases.wait.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve; }));
    const controller = new AbortController();
    const cwd = directory();
    const onStarted = vi.fn();
    const pending = runCommand("/bin/bash", ["-o", "pipefail", "-c", "touch marker"], {
      cwd, validateBash: true, onStarted, signal: controller.signal,
    });
    controller.abort();
    release();
    expect((await pending).error?.code).toBe("ABORT_ERR");
    expect(onStarted).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(cwd, "marker"))).toBe(false);
  });

  it.each([false, true])("isolates the actual command from the app runtime (background=%s)", async background => {
    vi.stubEnv("SYNAX_AGENT_SESSION_CHILD", "1");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATA_ROOT", "/app/data");
    vi.stubEnv("SYNAX_RUNTIME_SIDECAR_SOCKET", "/app/runtime.sock");
    vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", "host-secret");
    vi.stubEnv("SYNAX_RUNTIME_STORE_PATH", "/app/data/jsonl");
    try {
      const child = owned(process.execPath, ["-e", `
        const keys = ['NODE_ENV', 'DATA_ROOT', 'SYNAX_AGENT_SESSION_CHILD',
          'SYNAX_RUNTIME_SIDECAR_SOCKET', 'SYNAX_RUNTIME_SIDECAR_TOKEN', 'SYNAX_RUNTIME_STORE_PATH'];
        console.log(JSON.stringify(Object.fromEntries(keys.filter(k => process.env[k]).map(k => [k, process.env[k]]))));
      `], { background, env: { ...process.env } });
      const [output] = await once(child.stdout!, "data");
      expect(JSON.parse(output.toString())).toEqual({});
      expect(process.env.SYNAX_RUNTIME_SIDECAR_TOKEN).toBe("host-secret");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("returns output before detached cleanup but keeps shutdown waiting for it", async () => {
    const cwd = directory();
    const worker = path.join(cwd, "worker.cjs");
    fs.writeFileSync(worker, `process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000);`);
    const result = await runCommand(process.execPath, ["-e", `
      const child = require('node:child_process').spawn(process.execPath, [${JSON.stringify(worker)}], {
        detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      child.once('message', () => { console.log(child.pid); process.exit(0); });
    `]);
    const pid = Number(result.stdout.trim());
    descendantPids.push(pid);
    expect(result.status).toBe(0);
    expect(pid).toBeGreaterThan(1);
    await terminateOwnedCommands();
    expect(alive(pid)).toBe(false);
  }, 10000);

  it.each([false, true])("supports explicitly waiting for descendant cleanup (detached=%s)", async (detached) => {
    const cwd = directory();
    const worker = path.join(cwd, "worker.cjs");
    fs.writeFileSync(worker, `process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000);`);
    const result = await runCommand(process.execPath, ["-e", `
      const {spawn} = require('node:child_process');
      const child = spawn(process.execPath, [${JSON.stringify(worker)}], {
        detached: ${detached}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      child.once('message', () => { console.log(child.pid); process.exit(7); });
    `], { waitForCleanup: true });
    const pid = Number(result.stdout.trim());
    descendantPids.push(pid);
    expect(pid).toBeGreaterThan(1);
    expect(result.status).toBe(7);
    expect(alive(pid)).toBe(false);
  });

  it.each(["abort", "timeout", "shutdown"])("cleans up detached build children on %s without stopping another owner", async (reason) => {
    const cwd = directory();
    const worker = path.join(cwd, "worker.cjs");
    fs.writeFileSync(worker, `process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000);`);
    const independent = owned(process.execPath, ["-e", "console.log('ready');setInterval(() => {}, 1000)"]);
    await once(independent.stdout!, "data");
    const controller = new AbortController();
    const resultPromise = runCommand(process.execPath, ["-e", `
      const {spawn} = require('node:child_process');
      const child = spawn(process.execPath, [${JSON.stringify(worker)}], {
        detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      child.once('message', () => {
        require('node:fs').writeFileSync(${JSON.stringify(path.join(cwd, "pid"))}, String(child.pid));
        console.log('ready');
      });
      setInterval(() => {}, 1000);
    `], { signal: controller.signal, timeoutMs: reason === "timeout" ? 500 : 5000 });
    await vi.waitFor(() => expect(fs.existsSync(path.join(cwd, "pid"))).toBe(true));
    const pid = Number(fs.readFileSync(path.join(cwd, "pid"), "utf8"));
    descendantPids.push(pid);
    if (reason === "abort") controller.abort();
    if (reason === "shutdown") await terminateOwnedCommands();
    const result = await resultPromise;
    expect(result.timedOut).toBe(reason === "timeout");
    if (reason === "abort") expect(result.error?.code).toBe("ABORT_ERR");
    expect(alive(pid)).toBe(false);
    expect(alive(independent.pid!)).toBe(true);
  }, 10000);

  it("cleans up a detached child even when it inherits command output pipes", async () => {
    const cwd = directory();
    const worker = path.join(cwd, "worker.cjs");
    fs.writeFileSync(worker, `process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000);`);
    const result = await runCommand(process.execPath, ["-e", `
      const child = require('node:child_process').spawn(process.execPath, [${JSON.stringify(worker)}], {
        detached: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
      child.once('message', () => { console.log(child.pid); process.exit(0); });
    `], { timeoutMs: 5000 });
    const pid = Number(result.stdout.trim());
    descendantPids.push(pid);
    expect(result.timedOut).toBe(false);
    expect(result.status).toBe(0);
    expect(alive(pid)).toBe(false);
  }, 10000);

  it("runs 24 concurrent targets with one guardian and no per-command Node launchers", async () => {
    const targets = Array.from({ length: 24 }, () => owned("/bin/sh", ["-c", "echo ready; exec sleep 30"]));
    await Promise.all(targets.map((child) => once(child.stdout!, "data")));
    const table = processes();
    const hosts = table.filter((entry) => entry.parent === process.pid);
    expect(hosts.filter((entry) => entry.command.includes("process-guardian.cjs"))).toHaveLength(1);
    expect(hosts.filter((entry) => entry.command.includes("owned-process-runner.cjs"))).toHaveLength(0);
    for (const child of targets) {
      expect(table.find((entry) => entry.pid === child.pid)?.command).toMatch(/sleep 30$/);
    }
  });

  it("waits for the authoritative lease before allowing any command side effect", async () => {
    let release!: () => void;
    leases.wait.mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
    const cwd = directory();
    const child = owned("/bin/sh", ["-c", "echo ran > marker"], { cwd });
    const closed = once(child, "close");
    await pause(100);
    expect(fs.existsSync(path.join(cwd, "marker"))).toBe(false);
    release();
    await closed;
    expect(fs.readFileSync(path.join(cwd, "marker"), "utf8").trim()).toBe("ran");
  });

  it("does not run a command when registration is rejected", async () => {
    leases.wait.mockRejectedValueOnce(new Error("lease rejected"));
    const cwd = directory();
    const child = owned("/bin/sh", ["-c", "echo escaped > marker"], { cwd });
    await once(child, "close");
    expect(fs.existsSync(path.join(cwd, "marker"))).toBe(false);
  });

  it("does not start a cancelled command when its delayed lease later arrives", async () => {
    let release!: () => void;
    leases.wait.mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
    const cwd = directory();
    const child = owned("/bin/sh", ["-c", "echo escaped > marker"], { cwd });
    const closed = once(child, "close");
    child.kill("SIGKILL");
    await closed;
    release();
    await pause(30);
    expect(fs.existsSync(path.join(cwd, "marker"))).toBe(false);
  });

  it("preserves literal argv, cwd, stdin, environment and exit status", async () => {
    const cwd = directory();
    const args = ["two words", "$(touch escaped)", "'quoted'", "line\nbreak", ""];
    const result = await runCommand(process.execPath, ["-e", `
      let input = ''; process.stdin.on('data', chunk => input += chunk);
      process.stdin.on('end', () => {
        console.log(JSON.stringify({ args: process.argv.slice(1), cwd: process.cwd(), input, env: process.env.SYNAX_TEST_VALUE }));
        process.exit(7);
      });
    `, ...args], { cwd, stdin: "input\n\0bytes", env: { SYNAX_TEST_VALUE: "literal value" }, inheritEnv: false });
    expect(result.status).toBe(7);
    expect(JSON.parse(result.stdout)).toEqual({ args, cwd: fs.realpathSync(cwd), input: "input\n\0bytes", env: "literal value" });
    expect(fs.existsSync(path.join(cwd, "escaped"))).toBe(false);
  });

  it("kills timeout descendants and reaps descendants after their command exits", async () => {
    const cwd = directory();
    const timeout = await runShellCommand("echo $$ > pid; trap '' TERM; sleep 20", { cwd, timeoutMs: 150 });
    expect(timeout.timedOut).toBe(true);
    expect(alive(Number(fs.readFileSync(path.join(cwd, "pid"), "utf8")))).toBe(false);
    const done = await runShellCommand("sleep 20 </dev/null >/dev/null 2>&1 & echo $!", { cwd });
    expect(done.status).toBe(0);
    await vi.waitFor(() => expect(alive(Number(done.stdout.trim()))).toBe(false), { timeout: 4000 });
  });

  it("reaps command groups after the host is killed and then exits the guardian", async () => {
    const cwd = directory();
    const script = path.join(cwd, "host.mts");
    const module = pathToFileURL(path.resolve("services/local-node/modules/agent-runtime/owned-process.ts")).href;
    fs.writeFileSync(script, `import {spawnOwnedProcess} from ${JSON.stringify(module)};
      const child = spawnOwnedProcess('/bin/sh', ['-c', 'trap "" TERM; echo $$ > pid; sleep 30'], {cwd:${JSON.stringify(cwd)}});
      child.stdout.resume(); child.stderr.resume();
    `);
    const host = spawn(process.execPath, ["--import", "tsx", script], { stdio: "ignore", detached: true });
    children.push(host);
    await vi.waitFor(() => expect(fs.existsSync(path.join(cwd, "pid"))).toBe(true), { timeout: 5000 });
    const targetPid = Number(fs.readFileSync(path.join(cwd, "pid"), "utf8"));
    const guardianPid = processes().find((entry) => entry.parent === host.pid && entry.command.includes("process-guardian.cjs"))!.pid;
    const closed = once(host, "close");
    host.kill("SIGKILL");
    await closed;
    await vi.waitFor(() => {
      expect(alive(targetPid)).toBe(false);
      expect(alive(guardianPid)).toBe(false);
    }, { timeout: 5000 });
  }, 10000);

  it("reaps detached descendants after the command host crashes", async () => {
    const cwd = directory();
    const worker = path.join(cwd, "worker.cjs");
    fs.writeFileSync(worker, `
      process.on('SIGTERM', () => {});
      require('node:fs').writeFileSync(${JSON.stringify(path.join(cwd, "pid"))}, String(process.pid));
      setInterval(() => {}, 1000);
    `);
    const script = path.join(cwd, "host.mts");
    const module = pathToFileURL(path.resolve("services/local-node/modules/agent-runtime/owned-process.ts")).href;
    const target = `require('node:child_process').spawn(process.execPath, [${JSON.stringify(worker)}], {detached: true, stdio: 'ignore'});setInterval(() => {}, 1000);`;
    fs.writeFileSync(script, `import {spawnOwnedProcess} from ${JSON.stringify(module)};
      const child = spawnOwnedProcess(process.execPath, ['-e', ${JSON.stringify(target)}]);
      child.stdout.resume(); child.stderr.resume();
    `);
    const host = spawn(process.execPath, ["--import", "tsx", script], { stdio: "ignore", detached: true });
    children.push(host);
    await vi.waitFor(() => expect(fs.existsSync(path.join(cwd, "pid"))).toBe(true), { timeout: 5000 });
    const pid = Number(fs.readFileSync(path.join(cwd, "pid"), "utf8"));
    descendantPids.push(pid);
    const guardianPid = processes().find((entry) => entry.parent === host.pid && entry.command.includes("process-guardian.cjs"))!.pid;
    const closed = once(host, "close");
    host.kill("SIGKILL");
    await closed;
    await vi.waitFor(() => {
      expect(alive(pid)).toBe(false);
      expect(alive(guardianPid)).toBe(false);
    }, { timeout: 5000 });
  }, 10000);

  it("keeps a standalone command host alive until descendant cleanup is acknowledged", async () => {
    const cwd = directory();
    const worker = path.join(cwd, "worker.cjs");
    fs.writeFileSync(worker, `process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000);`);
    const script = path.join(cwd, "host.mts");
    const module = pathToFileURL(path.resolve("services/local-node/modules/agent-runtime/tools/exec-async.ts")).href;
    const target = `
      const child = require('node:child_process').spawn(process.execPath, [${JSON.stringify(worker)}], {
        detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      child.once('message', () => {
        require('node:fs').writeFileSync(${JSON.stringify(path.join(cwd, "pid"))}, String(child.pid));
        process.exit(0);
      });
    `;
    fs.writeFileSync(script, `import {runCommand} from ${JSON.stringify(module)};
      const result = await runCommand(process.execPath, ['-e', ${JSON.stringify(target)}]);
      console.log('completed:' + result.status);
    `);
    const host = spawn(process.execPath, ["--import", "tsx", script], { stdio: ["ignore", "pipe", "pipe"], detached: true });
    children.push(host);
    let output = "";
    host.stdout!.on("data", (data) => { output += data; });
    host.stderr!.resume();
    const closed = once(host, "close");
    await vi.waitFor(() => expect(fs.existsSync(path.join(cwd, "pid"))).toBe(true), { timeout: 5000 });
    const pid = Number(fs.readFileSync(path.join(cwd, "pid"), "utf8"));
    descendantPids.push(pid);
    await closed;
    expect(host.exitCode).toBe(0);
    expect(output).toContain("completed:0");
    expect(alive(pid)).toBe(false);
  }, 10000);

  it("fails closed if the guardian crashes and creates one replacement for later commands", async () => {
    const child = owned("/bin/sh", ["-c", "echo ready; exec sleep 30"]);
    await once(child.stdout!, "data");
    const guardianPid = processes().find((entry) => entry.parent === process.pid && entry.command.includes("process-guardian.cjs"))!.pid;
    const closed = once(child, "close");
    process.kill(guardianPid, "SIGKILL");
    await closed;
    expect(alive(child.pid!)).toBe(false);
    const replacement = owned("/bin/sh", ["-c", "echo ready; exec sleep 30"]);
    await once(replacement.stdout!, "data");
    const guardians = processes().filter((entry) => entry.parent === process.pid && entry.command.includes("process-guardian.cjs"));
    expect(guardians).toHaveLength(1);
    expect(guardians[0].pid).not.toBe(guardianPid);
  });
});
