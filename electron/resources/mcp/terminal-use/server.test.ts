








import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SERVER_PATH = fileURLToPath(new URL("server.mjs", import.meta.url));
const SERVER_SOURCE = readFileSync(SERVER_PATH, "utf8");

const MANIFEST_PATH = fileURLToPath(new URL("manifest.json", import.meta.url));

const TOKEN = "a".repeat(64);
const SESSION_ID = "session-terminal-use";

const TOOL_NAMES = [
  "terminal_close",
  "terminal_info",
  "terminal_interrupt",
  "terminal_list",
  "terminal_open",
  "terminal_read",
  "terminal_resize",
  "terminal_run",
  "terminal_secret_bind",
  "terminal_wait",
  "terminal_write",
];


const READ_ONLY_TOOLS = ["terminal_info", "terminal_list", "terminal_read", "terminal_wait"];


const FORBIDDEN_FIELD = /^(password|passphrase|otp|secret)$/;

interface Frame {
  jsonrpc: string;
  id?: number;
  result?: {
    protocolVersion?: string;
    capabilities?: Record<string, unknown>;
    serverInfo?: { name?: string; version?: string };
    tools?: ToolDefinition[];
    content?: { type: string; text: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

interface ToolDefinition {
  name: string;
  title?: string;
  description?: string;
  inputSchema: {
    type?: string;
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  annotations?: Record<string, unknown>;
}

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const OPEN_RESULT = {
  sessionId: "term-1",
  terminalId: "terminal-1",
  transport: "ssh",
  drivability: "structured",
  capabilities: { tty: true, resize: true, sentinel: true, multiplex: true, promptHints: [], secretSinks: ["stdin"] },
  state: "live",
  hostKeyFingerprint: "SHA256:abc",
};

const INFO_RESULT = {
  sessionId: "term-1",
  projectId: "p-1",
  rootId: "r-1",
  ownerSessionId: SESSION_ID,
  transport: "ssh",
  drivability: "structured",
  title: "ops@web-01",
  subtitle: "ssh · 10.0.8.12",
  terminalId: "terminal-1",
  state: "live",
  leaseOwner: "agent",
  cursor: 42,
  idleMs: 1200,
  capabilities: { tty: true, resize: true, sentinel: true, multiplex: true, promptHints: [], secretSinks: ["stdin"] },
  createdAt: "2026-11-24T02:00:00.000Z",
};

const children: TerminalChild[] = [];
const hosts: { close: () => Promise<void> }[] = [];
const tempDirs: string[] = [];


class TerminalChild {
  readonly frames: Frame[] = [];
  readonly invalidStdoutLines: string[] = [];
  stderr = "";
  private readonly child: ChildProcess;
  private readonly waiters = new Map<number, (frame: Frame) => void>();
  private buffer = "";
  private nextId = 1;

  constructor(env: Record<string, string>) {
    this.child = spawn(process.execPath, [SERVER_PATH], {
      
      
      env: { PATH: process.env.PATH ?? "", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout?.setEncoding("utf8");
    this.child.stdout?.on("data", (chunk: string) => this.consume(chunk));
    this.child.stderr?.setEncoding("utf8");
    this.child.stderr?.on("data", (chunk: string) => {
      this.stderr += chunk;
    });
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let frame: Frame;
      try {
        frame = JSON.parse(line) as Frame;
      } catch {
        this.invalidStdoutLines.push(line);
        continue;
      }
      if (!frame || frame.jsonrpc !== "2.0") {
        this.invalidStdoutLines.push(line);
        continue;
      }
      this.frames.push(frame);
      if (typeof frame.id === "number") {
        this.waiters.get(frame.id)?.(frame);
        this.waiters.delete(frame.id);
      }
    }
  }

  write(message: unknown): void {
    this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  request(method: string, params?: unknown, timeoutMs = 10_000): Promise<Frame> {
    return this.send(method, params, timeoutMs);
  }

  
  callTool(name: string, args?: unknown, timeoutMs = 10_000): Promise<Frame> {
    return this.send("tools/call", args === undefined ? { name } : { name, arguments: args }, timeoutMs);
  }

  private send(method: string, params: unknown, timeoutMs: number): Promise<Frame> {
    const id = this.nextId++;
    const frame = new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(`timeout waiting for ${method}; stderr=${this.stderr}`));
      }, timeoutMs);
      this.waiters.set(id, value => {
        clearTimeout(timer);
        resolve(value);
      });
    });
    this.write({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    return frame;
  }

  alive(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  async close(): Promise<void> {
    if (!this.alive()) return;
    const exited = new Promise<void>(resolve => this.child.once("exit", () => resolve()));
    this.child.stdin?.end();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 2_000);
    await exited;
    clearTimeout(timer);
  }
}

async function startHost(
  respond: (request: RecordedRequest, response: ServerResponse) => void,
): Promise<{ origin: string; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      const recorded: RecordedRequest = {
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body,
      };
      requests.push(recorded);
      respond(recorded, response);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  hosts.push({
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  });
  return { origin: `http://127.0.0.1:${port}`, requests };
}

function jsonResponse(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(payload));
}


async function startFixedHost(payload: unknown): Promise<{ origin: string; requests: RecordedRequest[] }> {
  return startHost((_request, response) => jsonResponse(response, 200, payload));
}

function launch(env: Record<string, string>): TerminalChild {
  const child = new TerminalChild({ SYNAX_MCP_SESSION_ID: SESSION_ID, SYNAX_TERMINAL_USE_TOKEN: TOKEN, ...env });
  children.push(child);
  return child;
}

async function handshake(child: TerminalChild): Promise<Frame> {
  const frame = await child.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "vitest", version: "0.0.0" },
  });
  child.notify("notifications/initialized");
  return frame;
}

function textOf(frame: Frame): string {
  return frame.result?.content?.[0]?.text ?? "";
}

function textJson(frame: Frame): Record<string, unknown> {
  return JSON.parse(textOf(frame)) as Record<string, unknown>;
}


function expectCleanStdout(child: TerminalChild): void {
  expect(child.invalidStdoutLines).toEqual([]);
  for (const frame of child.frames) expect(frame.jsonrpc).toBe("2.0");
}


function propertyNames(node: unknown): string[] {
  if (!node || typeof node !== "object") return [];
  const record = node as Record<string, unknown>;
  const own = Object.keys((record.properties as Record<string, unknown> | undefined) ?? {});
  return [...own, ...Object.values(record).flatMap(propertyNames)];
}

afterEach(async () => {
  for (const child of children.splice(0)) await child.close();
  for (const host of hosts.splice(0)) await host.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("terminal-use MCP server", () => {
  it("answers initialize with the negotiated protocol version and tools capability", async () => {
    const child = launch({});
    const frame = await handshake(child);

    expect(frame.result?.protocolVersion).toBe("2025-06-18");
    expect(frame.result?.capabilities?.tools).toEqual({});
    expect(frame.result?.serverInfo?.name).toBe("terminal-use");
    expectCleanStdout(child);
  }, 15_000);

  it("lists the eleven terminal tools with object input schemas", async () => {
    const child = launch({});
    await handshake(child);
    const frame = await child.request("tools/list");
    const tools = frame.result?.tools ?? [];

    expect(tools.map(tool => tool.name).sort()).toEqual(TOOL_NAMES);
    expect(tools).toHaveLength(11);
    for (const tool of tools) {
      expect(tool.name.startsWith("terminal_")).toBe(true);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.description?.length ?? 0).toBeGreaterThan(0);
      
      expect(tool.annotations?.title).toBeTruthy();
    }
    expectCleanStdout(child);
  }, 15_000);

  it("marks exactly the four read-only tools with readOnlyHint", async () => {
    const child = launch({});
    await handshake(child);
    const tools = (await child.request("tools/list")).result?.tools ?? [];

    for (const tool of tools) {
      const readOnly = tool.annotations?.readOnlyHint === true;
      expect(readOnly, tool.name).toBe(READ_ONLY_TOOLS.includes(tool.name));
      if (readOnly) {
        expect(tool.annotations).toMatchObject({ idempotentHint: true, openWorldHint: false });
      }
    }
    expectCleanStdout(child);
  }, 15_000);

  it("agrees with manifest.json on tool names, their order and the read-only flags", async () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      revision: number;
      tools: { name: string; summary: string; readOnly?: boolean }[];
    };
    const child = launch({});
    await handshake(child);
    const tools = (await child.request("tools/list")).result?.tools ?? [];

    expect(manifest.revision).toBeGreaterThan(0);
    expect(tools.map(tool => tool.name)).toEqual(manifest.tools.map(tool => tool.name));
    for (const tool of tools) {
      const shipped = manifest.tools.find(entry => entry.name === tool.name)!;
      expect(tool.annotations?.readOnlyHint === true, tool.name).toBe(shipped.readOnly === true);
    }
    expectCleanStdout(child);
  }, 15_000);

  it("never exposes a plaintext credential field in any inputSchema", async () => {
    const child = launch({});
    await handshake(child);
    const tools = (await child.request("tools/list")).result?.tools ?? [];

    for (const tool of tools)
      for (const name of propertyNames(tool.inputSchema))
        expect(FORBIDDEN_FIELD.test(name), `${tool.name}.${name}`).toBe(false);

    const write = tools.find(tool => tool.name === "terminal_write");
    const run = tools.find(tool => tool.name === "terminal_run");
    for (const tool of [write, run]) expect(propertyNames(tool!.inputSchema)).toContain("secretSlot");
    
    const wait = tools.find(tool => tool.name === "terminal_wait")!;
    expect(propertyNames(wait.inputSchema)).toEqual(
      expect.arrayContaining(["sessionId", "until", "timeoutMs", "idleMs", "pattern", "exit"]),
    );
    
    expect(write?.inputSchema.properties?.secretSlot).toMatchObject({ type: "string", pattern: "^slot_[a-z0-9]{8}$" });
    expectCleanStdout(child);
  }, 15_000);

  it("declares the documented limits in the schemas", async () => {
    const child = launch({});
    await handshake(child);
    const tools = (await child.request("tools/list")).result?.tools ?? [];
    const schema = (name: string) => tools.find(tool => tool.name === name)!.inputSchema.properties ?? {};

    expect(schema("terminal_write").data).toMatchObject({ type: "string", maxLength: 8192 });
    expect(schema("terminal_run").command).toMatchObject({ type: "string", maxLength: 8000 });
    expect(schema("terminal_run").timeoutMs).toMatchObject({ type: "integer", minimum: 1_000, maximum: 300_000 });
    expect(schema("terminal_wait").timeoutMs).toMatchObject({ type: "integer", maximum: 120_000 });
    expect(schema("terminal_resize").cols).toMatchObject({ type: "integer", minimum: 2, maximum: 500 });
    expect(schema("terminal_resize").rows).toMatchObject({ type: "integer", minimum: 1, maximum: 300 });
    expect(schema("terminal_open").transport).toMatchObject({
      enum: ["local-shell", "program", "container", "wsl", "ssh", "service"],
    });
    expect(schema("terminal_secret_bind").kind).toMatchObject({ enum: ["password", "passphrase", "otp"] });
  }, 15_000);

  it("posts terminal_open to the sessions collection and returns the host JSON", async () => {
    const host = await startFixedHost(OPEN_RESULT);
    const child = launch({ SYNAX_TERMINAL_USE_HOST_ORIGIN: host.origin });
    await handshake(child);

    const frame = await child.callTool("terminal_open", {
      transport: "ssh",
      target: "ops@web-01",
      argv: ["ssh", "ops@web-01"],
      cwd: "/srv",
      env: { LANG: "C.UTF-8" },
      title: "ops@web-01",
      
      actionTitle: "打开 web-01 终端",
    });

    expect(host.requests).toHaveLength(1);
    expect(host.requests[0].method).toBe("POST");
    expect(host.requests[0].url).toBe("/api/terminal-use/sessions");
    expect(host.requests[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(host.requests[0].headers["x-synax-mcp-session"]).toBe(SESSION_ID);
    expect(JSON.parse(host.requests[0].body)).toEqual({
      transport: "ssh",
      target: "ops@web-01",
      argv: ["ssh", "ops@web-01"],
      cwd: "/srv",
      env: { LANG: "C.UTF-8" },
      title: "ops@web-01",
    });
    expect(frame.result?.isError).toBeFalsy();
    expect(textJson(frame)).toEqual(OPEN_RESULT);
    expect(frame.result?.structuredContent).toEqual(OPEN_RESULT);
    expectCleanStdout(child);
  }, 20_000);

  it("maps every tool to its documented route under /api/terminal-use", async () => {
    const host = await startFixedHost({ ok: true });
    const child = launch({ SYNAX_TERMINAL_USE_HOST_ORIGIN: host.origin });
    await handshake(child);

    const calls: [string, unknown][] = [
      ["terminal_list", undefined],
      ["terminal_info", { sessionId: "term-1" }],
      ["terminal_read", { sessionId: "term-1", cursor: 7, limit: 50 }],
      ["terminal_write", { sessionId: "term-1", data: "yes\n", secretSlot: "slot_abcd1234", requestId: "r-1" }],
      ["terminal_run", { sessionId: "term-1", command: "whoami", timeoutMs: 5_000, expect: { idleMs: 500 }, secretSlot: "slot_abcd1234" }],
      ["terminal_wait", { sessionId: "term-1", until: { idleMs: 1_000 }, timeoutMs: 60_000 }],
      ["terminal_resize", { sessionId: "term-1", cols: 120, rows: 40 }],
      ["terminal_interrupt", { sessionId: "term-1" }],
      ["terminal_close", { sessionId: "term-1", destroySlots: true }],
      ["terminal_secret_bind", { sessionId: "term-1", kind: "password", label: "ops@web-01 password" }],
    ];
    for (const [name, args] of calls) {
      expect((await child.callTool(name, args)).result?.isError, name).toBeFalsy();
    }

    expect(host.requests.map(request => `${request.method} ${request.url}`)).toEqual([
      "GET /api/terminal-use/sessions",
      "GET /api/terminal-use/sessions/term-1",
      "POST /api/terminal-use/sessions/term-1/read",
      "POST /api/terminal-use/sessions/term-1/write",
      "POST /api/terminal-use/sessions/term-1/run",
      "POST /api/terminal-use/sessions/term-1/wait",
      "POST /api/terminal-use/sessions/term-1/resize",
      "POST /api/terminal-use/sessions/term-1/interrupt",
      "POST /api/terminal-use/sessions/term-1/close",
      "POST /api/terminal-use/sessions/term-1/secret",
    ]);
    for (const request of host.requests) expect(request.headers["x-synax-mcp-session"]).toBe(SESSION_ID);
    
    expect(JSON.parse(host.requests[2].body)).toEqual({ cursor: 7, limit: 50 });
    expect(JSON.parse(host.requests[3].body)).toEqual({
      data: "yes\n",
      secretSlot: "slot_abcd1234",
      requestId: "r-1",
    });
    expect(JSON.parse(host.requests[4].body)).toEqual({
      command: "whoami",
      timeoutMs: 5_000,
      expect: { idleMs: 500 },
      secretSlot: "slot_abcd1234",
    });
    expect(JSON.parse(host.requests[5].body)).toEqual({ until: { idleMs: 1_000 }, timeoutMs: 60_000 });
    expect(JSON.parse(host.requests[9].body)).toEqual({ kind: "password", label: "ops@web-01 password" });
    expectCleanStdout(child);
  }, 30_000);

  it("surfaces the host error code and message as a tool error", async () => {
    const host = await startHost((_request, response) =>
      jsonResponse(response, 409, { code: "LEASE_HELD_BY_HUMAN", error: "The user is driving this terminal." }),
    );
    const child = launch({ SYNAX_TERMINAL_USE_HOST_ORIGIN: host.origin });
    await handshake(child);

    const frame = await child.callTool("terminal_write", { sessionId: "term-1", data: "x" });

    expect(frame.result?.isError).toBe(true);
    expect(textJson(frame)).toMatchObject({
      code: "LEASE_HELD_BY_HUMAN",
      error: "The user is driving this terminal.",
    });
    expect(child.alive()).toBe(true);
    expectCleanStdout(child);
  }, 20_000);

  it("reports an unknown mutating outcome instead of inviting a blind retry", async () => {
    
    const host = await startHost((_request, response) => response.destroy());
    const child = launch({ SYNAX_TERMINAL_USE_HOST_ORIGIN: host.origin });
    await handshake(child);

    const frame = await child.callTool("terminal_run", { sessionId: "term-1", command: "rm -rf build" });

    expect(frame.result?.isError).toBe(true);
    expect(textJson(frame)).toMatchObject({ code: "TERMINAL_OUTCOME_UNKNOWN" });
    expect(textOf(frame)).toContain("terminal_info");
    expect(child.alive()).toBe(true);
  }, 20_000);

  it("lets only the slot handle cross stdio: a plaintext credential never reaches the host or any frame", async () => {
    const CANARY = "hunter2-plaintext-canary";
    const host = await startHost((request, response) => {
      if (request.url.endsWith("/secret")) {
        jsonResponse(response, 200, {
          slotId: "slot_abcd1234",
          masked: "••••",
          label: "ops@web-01 password",
          expiresAt: "2026-11-24T02:10:00.000Z",
        });
        return;
      }
      jsonResponse(response, 200, { ok: true, cursor: 99 });
    });
    const child = launch({ SYNAX_TERMINAL_USE_HOST_ORIGIN: host.origin });
    await handshake(child);

    const bind = await child.callTool("terminal_secret_bind", {
      sessionId: "term-1",
      kind: "password",
      label: "ops@web-01 password",
    });
    expect(textJson(bind)).toMatchObject({ slotId: "slot_abcd1234", masked: "••••" });

    
    
    const write = await child.callTool("terminal_write", {
      sessionId: "term-1",
      data: "{{secret:slot_abcd1234}}\n",
      secretSlot: "slot_abcd1234",
      password: CANARY,
    });
    expect(write.result?.isError).toBeFalsy();
    expect(JSON.parse(host.requests[1].body)).toEqual({
      data: "{{secret:slot_abcd1234}}\n",
      secretSlot: "slot_abcd1234",
    });

    const everything =
      JSON.stringify(child.frames) + child.stderr + host.requests.map(request => request.body).join("");
    expect(everything).not.toContain(CANARY);
    expectCleanStdout(child);
  }, 20_000);

  it("validates limits before any host request", async () => {
    const host = await startFixedHost({ ok: true });
    const child = launch({ SYNAX_TERMINAL_USE_HOST_ORIGIN: host.origin });
    await handshake(child);

    const cases: [string, unknown, string][] = [
      ["terminal_write", { sessionId: "term-1", data: "x".repeat(8 * 1024 + 1) }, "data"],
      
      ["terminal_write", { sessionId: "term-1", data: "终".repeat(3_000) }, "data"],
      ["terminal_run", { sessionId: "term-1", command: "x".repeat(8_001) }, "command"],
      ["terminal_run", { sessionId: "term-1", command: "ls", timeoutMs: 999 }, "timeoutMs"],
      ["terminal_run", { sessionId: "term-1", command: "ls", timeoutMs: 300_001 }, "timeoutMs"],
      ["terminal_wait", { sessionId: "term-1", until: { idleMs: 1 }, timeoutMs: 120_001 }, "timeoutMs"],
      ["terminal_wait", { sessionId: "term-1", until: { idleMs: 1, pattern: "ok" } }, "until"],
      ["terminal_resize", { sessionId: "term-1", cols: 1, rows: 40 }, "cols"],
      ["terminal_resize", { sessionId: "term-1", cols: 120, rows: 301 }, "rows"],
      ["terminal_write", { sessionId: "term-1", data: "x", secretSlot: "plaintext" }, "secretSlot"],
      ["terminal_insert", {}, "terminal_insert"],
    ];
    for (const [name, args, needle] of cases) {
      const frame = await child.callTool(name, args);
      const text = textOf(frame);
      if (frame.error) {
        expect(frame.error.code, name).toBe(-32602);
        expect(frame.error.message, name).toContain(needle);
      } else {
        expect(frame.result?.isError, name).toBe(true);
        expect(text, name).toContain(needle);
        expect(frame.result?.isError === true, name).toBe(true);
      }
    }
    
    expect(host.requests).toHaveLength(0);
    expect(child.alive()).toBe(true);
  }, 20_000);

  it("returns a tool error, not a crash, when the host origin is missing", async () => {
    const child = launch({});
    await handshake(child);

    const frame = await child.callTool("terminal_list");
    expect(frame.result?.isError).toBe(true);
    expect(textOf(frame)).toContain("可视化终端本地服务不可用");

    const listed = await child.request("tools/list");
    expect(listed.result?.tools).toHaveLength(11);
    expect(child.alive()).toBe(true);
    expectCleanStdout(child);
  }, 15_000);

  it("rejects a host origin that is not a loopback runtime address", async () => {
    const child = launch({ SYNAX_TERMINAL_USE_HOST_ORIGIN: "http://terminal.example.com:8080" });
    await handshake(child);

    const frame = await child.callTool("terminal_list");

    expect(frame.result?.isError).toBe(true);
    expect(textOf(frame)).toContain("可视化终端本地服务不可用");
    expect(child.alive()).toBe(true);
  }, 15_000);

  it("resolves the token from the data root when no inline token is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "terminal-use-token-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "runtime-access-token"), "data-root-token\n");
    const host = await startFixedHost({ sessions: [] });
    const child = new TerminalChild({
      PATH: process.env.PATH ?? "",
      SYNAX_TERMINAL_USE_HOST_ORIGIN: host.origin,
      SYNAX_MCP_SESSION_ID: SESSION_ID,
      SYNAX_DATA_ROOT: dir,
    });
    children.push(child);
    await handshake(child);

    const frame = await child.callTool("terminal_list");

    expect(frame.result?.isError).toBeFalsy();
    expect(host.requests[0].headers.authorization).toBe("Bearer data-root-token");
    expectCleanStdout(child);
  }, 20_000);

  it("asks to be mounted from a Synax session when the session header is unbound", async () => {
    const host = await startFixedHost({ sessions: [] });
    const child = new TerminalChild({
      PATH: process.env.PATH ?? "",
      SYNAX_TERMINAL_USE_HOST_ORIGIN: host.origin,
      SYNAX_TERMINAL_USE_TOKEN: TOKEN,
    });
    children.push(child);
    await handshake(child);

    const frame = await child.callTool("terminal_list");

    expect(frame.result?.isError).toBe(true);
    expect(textJson(frame)).toMatchObject({ code: "TERMINAL_SESSION_UNBOUND" });
    expect(host.requests).toHaveLength(0);
  }, 15_000);

  it("imports only node: built-ins and ../shared, never node-pty, with a 130 s host ceiling", async () => {
    
    const specifiers = [...SERVER_SOURCE.matchAll(/from\s+["']([^"']+)["']/g)].map(match => match[1]);
    expect(specifiers).toEqual(["node:path", "../shared/host-request.mjs", "../shared/stdio-tools.mjs"]);
    expect(specifiers.some(specifier => /pty/.test(specifier))).toBe(false);
    
    expect(SERVER_SOURCE).not.toMatch(/\brequire\s*\(/);
    
    expect(SERVER_SOURCE).toMatch(/const HOST_TIMEOUT_MS = 130_000;/);
    expect([...SERVER_SOURCE.matchAll(/requestHost\(/g)]).toHaveLength(1);
    expect(SERVER_SOURCE).toMatch(/requestHost\([^)]*, HOST_TIMEOUT_MS\)/);

    const host = await startFixedHost({ sessions: [] });
    const child = launch({ SYNAX_TERMINAL_USE_HOST_ORIGIN: host.origin });

    child.notify("notifications/whatever");
    child.write("this is not json");
    await handshake(child);
    await child.callTool("terminal_list");

    expect(child.stderr).toContain("[terminal-use]");
    expectCleanStdout(child);
    expect(child.frames.filter(frame => frame.id !== undefined)).toHaveLength(2);
  }, 20_000);

  it("exits cleanly when the host closes stdin", async () => {
    const child = launch({});
    await handshake(child);
    await child.close();

    expect(child.alive()).toBe(false);
    expectCleanStdout(child);
  }, 15_000);
});
