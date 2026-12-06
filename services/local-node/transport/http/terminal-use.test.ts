import { describe, expect, it, vi } from "vitest";
import { AgentRuntimeError } from "../../modules/agent-runtime/runtime-errors.js";
import { TerminalUseError } from "../../modules/terminal-use/errors.js";
import type { TerminalUseCaller, TerminalUseService } from "../../modules/terminal-use/session-service.js";
import { createTerminalUseRoutes } from "./terminal-use.js";

const caller: TerminalUseCaller = { sessionId: "chat-1", projectId: "p1", workDir: "/tmp", rootId: "repo-1" };
const HEADER = { "X-Synax-MCP-Session": "chat-1" };

function fixture() {
  const service = {
    open: vi.fn(async () => ({ sessionId: "tu_1", terminalId: "pty_1", state: "starting" })),
    list: vi.fn(async () => [{ sessionId: "tu_1", title: "ops", transport: "local-shell", state: "idle", leaseOwner: "none", idleMs: 900 }]),
    info: vi.fn(async () => ({ sessionId: "tu_1", state: "idle" })),
    read: vi.fn(async () => ({ lines: ["ok"], cursor: 3, state: "live", idleMs: 0, truncated: false })),
    write: vi.fn(async () => ({ ok: true, cursor: 4 })),
    run: vi.fn(async () => ({ exitCode: 0, evidence: "sentinel", output: "ok", truncated: false, timedOut: false, interrupted: false, durationMs: 5, cursor: 4 })),
    wait: vi.fn(async () => ({ matched: false, state: "live", idleMs: 0, cursor: 4 })),
    resize: vi.fn(async () => ({ ok: true })),
    interrupt: vi.fn(async () => ({ ok: true })),
    close: vi.fn(async () => ({ closed: true })),
    lease: vi.fn(async () => ({ ok: true, leaseOwner: "human" })),
    secret: vi.fn(() => ({
      slotId: "slot_abcdefgh",
      masked: "••••",
      label: "ops password",
      expiresAt: "2099-01-01T00:00:00.000Z",
      form: {
        formId: "form_1",
        revision: 1,
        alg: "ECDH-P256-HKDF-SHA256-AES-256-GCM",
        publicKeySpkiB64: "spki",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    })),
    answer: vi.fn(() => ({ slotId: "slot_abcdefgh", masked: "••••", label: "ops password", expiresAt: "2099-01-01T00:00:00.000Z" })),
  };
  const callerForSession = vi.fn(async (sessionId: string) => (sessionId === "chat-1" ? caller : null));
  const routes = createTerminalUseRoutes({ service: service as unknown as TerminalUseService, callerForSession });
  const post = (path: string, body: unknown = {}, headers: Record<string, string> = HEADER) =>
    routes.request(`http://localhost${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const get = (path: string, headers: Record<string, string> = HEADER) =>
    routes.request(`http://localhost${path}`, { method: "GET", headers });
  return { service, callerForSession, routes, post, get };
}

describe("terminal-use routes: caller resolution", () => {
  it("registers every §4.3 route and forwards to the service with the header's caller", async () => {
    const { service, post, get } = fixture();
    const session = "/sessions/tu_1";
    expect((await post("/sessions", { transport: "local-shell", cwd: "/tmp" })).status).toBe(200);
    expect((await get("/sessions?projectId=p1")).status).toBe(200);
    expect((await get("/sessions")).status).toBe(200);
    expect((await get(session)).status).toBe(200);
    for (const [path, body] of [
      [`${session}/read`, { cursor: 7, limit: 50 }],
      [`${session}/write`, { data: "ls\n", requestId: "req-12345678" }],
      [`${session}/run`, { command: "ls", timeoutMs: 5000 }],
      [`${session}/wait`, { until: { idleMs: 1000 }, timeoutMs: 60000 }],
      [`${session}/resize`, { cols: 120, rows: 40 }],
      [`${session}/interrupt`, {}],
      [`${session}/close`, { destroySlots: true }],
      [`${session}/secret`, { kind: "password", label: "ops" }],
      [`${session}/secret/answer`, { formId: "form_1", ivB64: "aXY=", ctB64: "Y3Q=", clientPublicKeyB64: "c3BraQ==" }],
      [`${session}/lease`, { action: "take" }],
    ] as const) {
      const response = await post(path, body);
      expect(response.status, path).toBe(200);
    }
    expect(service.open).toHaveBeenCalledWith(caller, { transport: "local-shell", cwd: "/tmp" });
    expect(service.list).toHaveBeenCalledWith(caller);
    expect(service.info).toHaveBeenCalledWith(caller, "tu_1");
    expect(service.read).toHaveBeenCalledWith(caller, "tu_1", { cursor: 7, limit: 50 });
    expect(service.write).toHaveBeenCalledWith(caller, "tu_1", { data: "ls\n", requestId: "req-12345678" });
    expect(service.run).toHaveBeenCalledWith(caller, "tu_1", { command: "ls", timeoutMs: 5000, signal: expect.any(AbortSignal) });
    expect(service.wait).toHaveBeenCalledWith(caller, "tu_1", { until: { idleMs: 1000 }, timeoutMs: 60000, signal: expect.any(AbortSignal) });
    expect(service.resize).toHaveBeenCalledWith(caller, "tu_1", 120, 40);
    expect(service.interrupt).toHaveBeenCalledWith(caller, "tu_1");
    expect(service.close).toHaveBeenCalledWith(caller, "tu_1");
    expect(service.lease).toHaveBeenCalledWith(caller, "tu_1", "take");
    expect(service.secret).toHaveBeenCalledWith(caller, "tu_1", { kind: "password", label: "ops" });
    expect(service.answer).toHaveBeenCalledWith(
      caller,
      "tu_1",
      expect.objectContaining({ formId: "form_1", ivB64: "aXY=", ctB64: "Y3Q=", clientPublicKeyB64: "c3BraQ==" }),
    );
    expect(await (await get("/sessions?projectId=p1")).json()).toEqual({ sessions: [expect.objectContaining({ sessionId: "tu_1" })] });
    expect(service.list).toHaveBeenCalledTimes(3);
  });

  it("refuses an unknown MCP session with 403 and does not reach the service", async () => {
    const { service, post, get, callerForSession } = fixture();
    expect((await get("/sessions/tu_1", { "X-Synax-MCP-Session": "nobody" })).status).toBe(403);
    expect(await (await post("/sessions", { transport: "local-shell" }, { "X-Synax-MCP-Session": "nobody" })).json()).toMatchObject({
      code: "MCP_SESSION_REQUIRED",
    });
    expect((await get("/sessions/tu_1", { "X-Synax-MCP-Session": "" })).status).toBe(403);
    expect(service.open).not.toHaveBeenCalled();
    expect(callerForSession).toHaveBeenCalledTimes(2);
  });

  it("403s a body sessionId or projectId that does not match the caller", async () => {
    const { service, post, get } = fixture();
    const mismatch = await post("/sessions", { transport: "local-shell", sessionId: "chat-2", projectId: "p1" });
    expect(mismatch.status).toBe(403);
    expect(await mismatch.json()).toEqual({
      code: "CALLER_MISMATCH",
      error: expect.any(String),
      details: { reason: "session-mismatch" },
    });
    expect((await post("/sessions", { transport: "local-shell", projectId: "p9" })).status).toBe(403);
    expect((await get("/sessions?projectId=p9")).status).toBe(403);
    expect(await (await get("/sessions?projectId=p9")).json()).toMatchObject({ code: "CALLER_MISMATCH" });
    expect(service.open).not.toHaveBeenCalled();
  });

  it("without the header the trusted desktop caller must name the project", async () => {
    const { service, post, get } = fixture();
    const none: Record<string, string> = {};
    expect((await post("/sessions", { transport: "local-shell" }, none)).status).toBe(400);
    expect((await get("/sessions", none)).status).toBe(400);
    const opened = await post("/sessions", { transport: "local-shell", projectId: "p1", sessionId: "chat-9", cwd: "/tmp" }, none);
    expect(opened.status).toBe(200);
    expect(service.open).toHaveBeenCalledWith({ sessionId: "chat-9", projectId: "p1", rootId: undefined, workDir: "/tmp" }, expect.objectContaining({ transport: "local-shell" }));
  });

  it("lets the trusted desktop lease and read by naming its project in the body", async () => {
    const { service, post } = fixture();
    const desktop: Record<string, string> = {};
    const leased = await post("/sessions/tu_1/lease", { projectId: "p1", action: "take" }, desktop);
    expect(leased.status).toBe(200);
    expect(service.lease).toHaveBeenCalledWith(
      { sessionId: null, projectId: "p1", rootId: undefined, workDir: undefined },
      "tu_1",
      "take",
    );
    const read = await post("/sessions/tu_1/read", { projectId: "p1", cursor: 3 }, desktop);
    expect(read.status).toBe(200);
    expect(service.read).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p1" }),
      "tu_1",
      expect.objectContaining({ cursor: 3 }),
    );
  });

  it("a superseded execution lease is 409 EXECUTION_SUPERSEDED", async () => {
    const { service, post } = fixture();
    const previous = { sessionId: "chat-0", runId: "run-0", epoch: "e0", hostId: "local:test" };
    const response = await post("/sessions/tu_1/run", { command: "ls", execution: previous });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "EXECUTION_SUPERSEDED" });
    expect(service.run).not.toHaveBeenCalled();
  });
});

describe("terminal-use routes: validation and errors", () => {
  it("validates bodies before the service and reports { code, error }", async () => {
    const { service, post } = fixture();
    for (const [path, body] of [
      ["/sessions", { transport: "wsl-x" }],
      ["/sessions", { transport: "program", argv: Array.from({ length: 65 }, () => "x") }],
      ["/sessions", { transport: "program", argv: ["sh"], env: { "bad name": "1" } }],
      ["/sessions/tu_1/read", { limit: 0 }],
      ["/sessions/tu_1/write", { data: "" }],
      ["/sessions/tu_1/write", { data: "x", requestId: "short" }],
      ["/sessions/tu_1/run", { command: "" }],
      ["/sessions/tu_1/run", { command: "ls", timeoutMs: 999_999 }],
      ["/sessions/tu_1/run", { command: "ls", expect: {} }],
      ["/sessions/tu_1/wait", { until: { idleMs: 1, pattern: "x" } }],
      ["/sessions/tu_1/wait", { until: { idleMs: 120_001 } }],
      ["/sessions/tu_1/wait", { until: { exit: false } }],
      ["/sessions/tu_1/wait", { until: { pattern: "x" }, timeoutMs: 120_001 }],
      ["/sessions/tu_1/resize", { cols: 1, rows: 40 }],
      ["/sessions/tu_1/lease", { action: "steal" }],
      ["/sessions/tu_1/secret", { kind: "token" }],
    ] as const) {
      const response = await post(path, body);
      expect(response.status, `${path} ${JSON.stringify(body)}`).toBe(400);
      expect(await response.json(), `${path} ${JSON.stringify(body)}`).toMatchObject({ code: "INVALID_INPUT", error: expect.any(String) });
    }
    expect(service.run).not.toHaveBeenCalled();
    expect(service.wait).not.toHaveBeenCalled();
    expect((await post("/sessions/tu_1/run", "not json")).status).toBe(400);
  });

  it("serializes service errors with the §4.3 codes and statuses", async () => {
    const { service, post } = fixture();
    service.write.mockRejectedValueOnce(new TerminalUseError("LEASE_HELD_BY_HUMAN", "A person is typing in this terminal.", 409));
    service.run.mockRejectedValueOnce(new AgentRuntimeError("Too many running terminals.", "TERMINAL_ERROR", 429));
    service.close.mockRejectedValueOnce(new TerminalUseError("SESSION_UNCONFIRMED", "read-only", 409, { reason: "history" }));
    expect(await (await post("/sessions/tu_1/write", { data: "x" })).json()).toEqual({
      code: "LEASE_HELD_BY_HUMAN",
      error: "A person is typing in this terminal.",
    });
    const capacity = await post("/sessions/tu_1/run", { command: "ls" });
    expect(capacity.status).toBe(429);
    expect(await capacity.json()).toMatchObject({ code: "CAPACITY" });
    const unconfirmed = await post("/sessions/tu_1/close", {});
    expect(unconfirmed.status).toBe(409);
    expect(await unconfirmed.json()).toEqual({
      code: "SESSION_UNCONFIRMED",
      error: "read-only",
      details: { reason: "history" },
    });
    service.run.mockRejectedValueOnce(new TerminalUseError("SESSION_NOT_FOUND", "Terminal session not found: tu_x", 404));
    const missing = await post("/sessions/tu_1/run", { command: "ls" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "SESSION_NOT_FOUND" });
    expect(await (await post("/sessions/tu_1/secret", { kind: "otp" })).json()).toMatchObject({
      slotId: "slot_abcdefgh",
      masked: "••••",
      form: { formId: "form_1", alg: "ECDH-P256-HKDF-SHA256-AES-256-GCM" },
    });
    
    service.answer.mockImplementationOnce(() => {
      throw new TerminalUseError("PLAINTEXT_REJECTED", "Send the sealed payload, not answers.", 400);
    });
    const plaintext = await post("/sessions/tu_1/secret/answer", {
      formId: "form_1",
      ivB64: "aXY=",
      ctB64: "Y3Q=",
      clientPublicKeyB64: "c3BraQ==",
      answers: { value: "hunter2" },
    });
    expect(plaintext.status).toBe(400);
    expect(await plaintext.json()).toMatchObject({ code: "PLAINTEXT_REJECTED" });
  });
});
