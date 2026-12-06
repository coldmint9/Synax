import fs from "node:fs";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentRuntimeError } from "../agent-runtime/runtime-errors.js";
import { FakeTerminalManager, type FakeTerminal } from "./__fixtures__/fake-terminal-manager.js";
import { MAX_OUTPUT_BYTES, TerminalUseService, type TerminalUseCaller } from "./session-service.js";

const caller: TerminalUseCaller = { sessionId: "chat-1", projectId: "p1", workDir: os.tmpdir(), rootId: "repo-1" };
const desktop: TerminalUseCaller = { sessionId: null, projectId: "p1", workDir: os.tmpdir() };
const tmp = fs.realpathSync(os.tmpdir());
let manager: FakeTerminalManager;
let service: TerminalUseService;

beforeEach(() => {
  vi.useFakeTimers();
  manager = new FakeTerminalManager();
  service = new TerminalUseService({ manager, newSessionId: () => `tu_${Math.random().toString(16).slice(2, 10)}` });
});
afterEach(() => vi.useRealTimers());

const flush = (ms = 100) => vi.advanceTimersByTimeAsync(ms);

const settled = async <T>(promise: Promise<T>, ms = 100) => (await Promise.all([promise, flush(ms)]))[0];
const tokenOf = (written: string) =>
  /printf '\\036%s:%d\\036\\n' ([0-9a-f]{16}) \$\?$/.exec(written.replace(/\n$/, ""))![1];

async function opened(transport: "local-shell" | "program" = "local-shell", extra: Record<string, unknown> = {}) {
  const view = await service.open(caller, { transport, cwd: os.tmpdir(), ...extra });
  return { view, terminal: manager.terminals.get(view.terminalId)! };
}


function shellAnswering(terminal: FakeTerminal, output: string, code: number) {
  terminal.onWrite = (data, t) => {
    const token = tokenOf(data);
    setTimeout(() => t.emit(`${data.replace(/\n$/, "")}\r\n\x1e${token}:B\x1e\r\n${output}\x1e${token}:${code}\x1e\n$ `), 5);
  };
}

describe("open", () => {
  it("creates the terminal through the manager with the idempotent requestKey and the caller as owner", async () => {
    const { view } = await opened("local-shell", { title: "ops box", env: { FOO: "1" } });
    expect(manager.created).toHaveLength(1);
    expect(manager.created[0]).toMatchObject({
      projectId: "p1",
      rootId: "repo-1",
      ownerSessionId: "chat-1",
      cwd: tmp,
      kind: "terminal",
      title: "ops box",
      env: { FOO: "1" },
    });
    expect(manager.created[0].requestKey).toMatch(/^terminal-use:p1:local-shell:[0-9a-f]{32}$/);
    expect(manager.created[0].shellArgs).toEqual(["-l"]);
    expect(view).toMatchObject({
      sessionId: expect.stringMatching(/^tu_[0-9a-f]{8}$/),
      terminalId: expect.stringMatching(/^pty_/),
      transport: "local-shell",
      drivability: "structured",
      state: "starting",
      leaseOwner: "none",
      ownerSessionId: "chat-1",
      rootId: "repo-1",
      capabilities: { sentinel: true },
    });
  });

  it("is idempotent per project and target, and distinct per cwd", async () => {
    const first = await opened("local-shell");
    const again = await service.open(caller, { transport: "local-shell", cwd: os.tmpdir() });
    const other = await service.open(caller, { transport: "local-shell", cwd: "/" });
    expect(again.sessionId).toBe(first.view.sessionId);
    expect(manager.created).toHaveLength(2);
    expect(other.sessionId).not.toBe(first.view.sessionId);
    const elsewhere = await service.open({ ...caller, projectId: "p2", workDir: os.tmpdir() }, { transport: "local-shell", cwd: os.tmpdir() });
    expect(elsewhere.sessionId).not.toBe(first.view.sessionId);
    expect(manager.created[2].projectId).toBe("p2");
  });

  it("re-binds a terminal the manager still holds under the same key after the registry forgot it", async () => {
    const first = await opened();
    const rebound = new TerminalUseService({ manager });
    const view = await rebound.open(caller, { transport: "local-shell", cwd: os.tmpdir() });
    expect(manager.created).toHaveLength(1);
    expect(view.terminalId).toBe(first.view.terminalId);
    expect(view.sessionId).not.toBe(first.view.sessionId);
  });

  it("maps capacity and invalid transports", async () => {
    await expect(service.open(caller, { transport: "wsl" as never })).rejects.toMatchObject({ code: "TRANSPORT_UNSUPPORTED", status: 501 });
    manager.createError = new AgentRuntimeError("Too many running terminals.", "TERMINAL_ERROR", 429);
    await expect(service.open(caller, { transport: "local-shell", cwd: os.tmpdir() })).rejects.toMatchObject({
      code: "CAPACITY",
      status: 429,
    });
  });

  it("needs a cwd for local shells and validates that it exists", async () => {
    const noCwd = new TerminalUseService({ manager });
    await expect(noCwd.open({ sessionId: null, projectId: "p1" }, { transport: "local-shell" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.open(caller, { transport: "local-shell", cwd: "/definitely/not/here" })).rejects.toMatchObject({
      code: "WORKSPACE_UNAVAILABLE",
      status: 409,
    });
  });
});

describe("lease", () => {
  it("denies agent writes as a structured result while a human holds the lease, and recovers after release", async () => {
    const { view, terminal } = await opened();
    manager.write(view.terminalId, "human\n", "human-req-0001", false, "human");
    expect(await service.write(caller, view.sessionId, { data: "agent\n", requestId: "agent-req-0001" })).toEqual({
      ok: false,
      denied: { reason: "lease-held-by-human" },
    });
    expect([...terminal.inputs.keys()]).toEqual(["human-req-0001"]);
    expect((await service.info(caller, view.sessionId)).leaseOwner).toBe("human");

    expect(service.lease(desktop, view.sessionId, "release")).toEqual({ ok: true, leaseOwner: "agent" });
    expect(await service.write(caller, view.sessionId, { data: "agent\n", requestId: "agent-req-0002" })).toEqual({
      ok: true,
      cursor: terminal.sequence,
    });
  });

  it("take hands the lease to the human; an agent run is refused with 409 LEASE_HELD_BY_HUMAN", async () => {
    const { view } = await opened();
    expect(service.lease(desktop, view.sessionId, "take")).toEqual({ ok: true, leaseOwner: "human" });
    await expect(settled(service.run(caller, view.sessionId, { command: "pwd" }))).rejects.toMatchObject({
      code: "LEASE_HELD_BY_HUMAN",
      status: 409,
    });
    await expect(service.interrupt(caller, view.sessionId)).rejects.toMatchObject({ code: "LEASE_HELD_BY_HUMAN" });
    expect(() => service.lease(desktop, view.sessionId, "handover" as never)).toThrow(/take.*release/);
  });
});

describe("run", () => {
  it("returns the sentinel exit code on a structured session and records the last command", async () => {
    const { view, terminal } = await opened();
    shellAnswering(terminal, "hello\r\n", 1);
    const promise = service.run(caller, view.sessionId, { command: "false" });
    await flush();
    expect(await promise).toMatchObject({ exitCode: 1, evidence: "sentinel", output: "hello", timedOut: false });
    expect((await service.info(caller, view.sessionId)).lastCommand).toMatchObject({ command: "false", exitCode: 1 });
  });

  it("returns exitCode null with evidence idle on a program session and says the exit code is unavailable", async () => {
    const { view, terminal } = await opened("program", { argv: ["cat"] });
    
    terminal.onWrite = (data, t) => setTimeout(() => t.emit(`${data.replace(/\n$/, "")}\r\n${data}`), 5);
    const promise = service.run(caller, view.sessionId, { command: "hello" });
    await flush(700);
    const result = await promise;
    expect(result).toMatchObject({ exitCode: null, evidence: "idle", timedOut: false, interrupted: false, output: "hello" });
    expect(result.note).toMatch(/cannot report an exit code/i);
    expect([...terminal.inputs.values()]).toEqual(["false:hello\n"]);
  });

  it("validates the command before touching the terminal", async () => {
    const { view, terminal } = await opened();
    await expect(service.run(caller, view.sessionId, { command: "  " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.run(caller, view.sessionId, { command: "a\u0000b" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.run(caller, view.sessionId, { command: "x".repeat(8001) })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.run(caller, view.sessionId, { command: "pwd", timeoutMs: 10 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.run(caller, view.sessionId, { command: "pwd", timeoutMs: 999_999 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.run(caller, view.sessionId, { command: "pwd", expect: { pattern: "(" } })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.run(caller, view.sessionId, { command: "pwd", expect: {} })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    
    await expect(service.run(caller, view.sessionId, { command: "pwd", secretSlot: "slot_abcdefgh" })).rejects.toMatchObject({
      code: "SECRET_UNKNOWN",
      status: 404,
    });
    expect(terminal.inputs.size).toBe(0);
  });

  it("interrupt writes \\x03 and settles the in-flight run with exitCode null", async () => {
    const { view, terminal } = await opened();
    terminal.onWrite = () => {};
    const promise = service.run(caller, view.sessionId, { command: "sleep 1000", timeoutMs: 60_000 });
    await flush();
    expect(await service.interrupt(caller, view.sessionId)).toEqual({ ok: true });
    const result = await promise;
    expect(result).toMatchObject({ exitCode: null, interrupted: true, timedOut: false });
    expect([...terminal.inputs.values()]).toEqual([
      expect.stringMatching(
        /^false:printf '\\036%s:B\\036\\n' ([0-9a-f]{16}); sleep 1000; printf '\\036%s:%d\\036\\n' \1 \$\?\n$/,
      ),
      "false:\x03",
    ]);
  });
});

describe("read / wait / resize", () => {
  it("reads incrementally after the cursor and caps output", async () => {
    const { view, terminal } = await opened();
    terminal.emit(`${"y".repeat(40_000)}\r\n`);
    const first = await service.read(caller, view.sessionId);
    expect(first.truncated).toBe(true);
    expect(Buffer.byteLength(first.lines.join("\n"))).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
    expect(first.state).toBe("live");
    expect(await service.read(caller, view.sessionId)).toMatchObject({ lines: [], cursor: first.cursor });
    terminal.emit("next\r\n");
    expect(await service.read(caller, view.sessionId)).toMatchObject({ lines: ["next"], state: "live" });
    await expect(service.read(caller, view.sessionId, { limit: 0 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("wait answers matched:false on timeout and caps matched output", async () => {
    const { view, terminal } = await opened();
    const waiting = service.wait(caller, view.sessionId, { until: { pattern: "ready" }, timeoutMs: 1000 });
    await flush(500);
    terminal.emit(`${"x".repeat(40_000)} ready\r\n`);
    expect(await waiting).toMatchObject({ matched: true, state: "live" });
    const timedOut = service.wait(caller, view.sessionId, { until: { idleMs: 50 }, timeoutMs: 20 });
    await flush(30);
    expect(await timedOut).toMatchObject({ matched: false, state: "live" });
    await expect(service.wait(caller, view.sessionId, { until: { idleMs: 1, pattern: "x" } as never })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(service.wait(caller, view.sessionId, { until: { exit: true }, timeoutMs: 120_001 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("resizes through the manager", async () => {
    const { view } = await opened();
    expect(await service.resize(caller, view.sessionId, 120, 40)).toEqual({ ok: true });
    expect(manager.get(view.terminalId)).toMatchObject({ cols: 120, rows: 40 });
    await expect(service.resize(caller, view.sessionId, 1, 40)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("lifecycle", () => {
  it("refuses writes to unconfirmed and exited sessions with the §4.3 codes", async () => {
    await expect(service.write(caller, "tu_missing", { data: "x" })).rejects.toMatchObject({ code: "SESSION_NOT_FOUND", status: 404 });
    const { view } = await opened();
    await expect(service.write({ ...caller, projectId: "other" }, view.sessionId, { data: "x" })).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    const terminal = manager.terminals.get(view.terminalId)!;
    
    terminal.info = { ...terminal.info, state: "unconfirmed" };
    expect((await service.info(caller, view.sessionId)).state).toBe("unconfirmed");
    await expect(service.write(caller, view.sessionId, { data: "x" })).rejects.toMatchObject({ code: "SESSION_UNCONFIRMED", status: 409 });
    await expect(service.run(caller, view.sessionId, { command: "pwd" })).rejects.toMatchObject({ code: "SESSION_UNCONFIRMED" });
    await expect(service.resize(caller, view.sessionId, 80, 24)).rejects.toMatchObject({ code: "SESSION_UNCONFIRMED" });
    expect(await service.read(caller, view.sessionId)).toMatchObject({ state: "unconfirmed" });
    terminal.info = { ...terminal.info, state: "active" };
    terminal.exit(0);
    await expect(service.write(caller, view.sessionId, { data: "x" })).rejects.toMatchObject({ code: "SESSION_ENDED", status: 409 });
    expect((await service.info(caller, view.sessionId)).state).toBe("exited");
  });

  it("close stops and removes the record so the same target opens fresh", async () => {
    const { view } = await opened();
    expect(await service.close(caller, view.sessionId)).toEqual({ closed: true });
    expect(manager.stopped).toEqual([view.terminalId]);
    expect(manager.removed).toEqual([view.terminalId]);
    await expect(service.info(caller, view.sessionId)).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    const reopened = await service.open(caller, { transport: "local-shell", cwd: os.tmpdir() });
    expect(reopened.terminalId).not.toBe(view.terminalId);
  });

  it("lists the caller's sessions", async () => {
    const a = await opened();
    const b = await opened("program", { argv: ["cat"] });
    await service.open({ ...caller, projectId: "p2", workDir: os.tmpdir() }, { transport: "local-shell", cwd: os.tmpdir() });
    const items = await service.list(caller);
    expect(items).toHaveLength(2);
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId: b.view.sessionId, transport: "program", state: "starting", leaseOwner: "none" }),
        expect.objectContaining({ sessionId: a.view.sessionId, transport: "local-shell" }),
      ]),
    );
  });

  it("binds a credential slot and opens a sealed form the session view advertises", async () => {
    const { view } = await opened();
    const bound = service.secret(caller, view.sessionId, { kind: "password", label: "ops password" });
    expect(bound).toMatchObject({
      slotId: expect.stringMatching(/^slot_[a-z0-9]{8}$/),
      label: "ops password",
      expiresAt: expect.any(String),
      form: {
        formId: expect.any(String),
        alg: "ECDH-P256-HKDF-SHA256-AES-256-GCM",
        publicKeySpkiB64: expect.any(String),
      },
    });
    
    expect(Object.keys(bound).sort()).toEqual(["expiresAt", "form", "label", "masked", "slotId"]);
    const info = await service.info(caller, view.sessionId);
    expect(info.pendingKind).toBe("credential");
    expect(info.pendingSecret).toMatchObject({
      formId: bound.form.formId,
      publicKeySpkiB64: bound.form.publicKeySpkiB64,
      masked: bound.masked,
    });
  });
});
