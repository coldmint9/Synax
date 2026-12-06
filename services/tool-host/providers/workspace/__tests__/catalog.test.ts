import http from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ToolCatalog } from "../../../manifest.js";
import {
  TOOL_HOST_ENDPOINTS,
  TOOL_HOST_PROTOCOL,
  type ExecuteStreamEvent,
  type ToolManifestResponse,
  type ToolProvider,
  type ToolProviderSource,
} from "../../../protocol.js";
import { createToolHostServer, type ToolHostServer } from "../../../server.js";
import { toModelToolName } from "../../../../local-node/modules/agent-runtime/loop-ai-tools.js";
import {
  WORKSPACE_TOOL_IDS,
  createWorkspaceProvider,
  workspaceManifest,
  workspaceTools,
  terminateWorkspaceProcesses,
} from "../index.js";

const TOKEN = "workspace-catalog-token";
const roots: string[] = [];
const servers: ToolHostServer[] = [];
const workspace = mkdtempSync(join(tmpdir(), "synax-workspace-catalog-"));

beforeAll(() => {
  roots.push(workspace);
  writeFileSync(join(workspace, "hello.txt"), "hi\n");
});

afterAll(async () => {
  for (const server of servers.splice(0)) await server.close();
  await terminateWorkspaceProcesses();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

interface RawResponse {
  status: number;
  body: string;
}

function request(
  socketPath: string,
  path: string,
  body?: unknown,
  options: { method?: string } = {},
): Promise<RawResponse> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path,
        method: options.method ?? (payload === undefined ? "GET" : "POST"),
        headers: {
          authorization: `Bearer ${TOKEN}`,
          ...(payload === undefined
            ? {}
            : {
                "content-type": "application/json",
                "content-length": Buffer.byteLength(payload),
              }),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function startHost(
  providers: readonly ToolProviderSource[],
): Promise<string> {
  const socketRoot = mkdtempSync(join(tmpdir(), "synax-workspace-socket-"));
  roots.push(socketRoot);
  const socketPath = join(socketRoot, "tool-host.sock");
  const server = createToolHostServer({ socketPath, token: TOKEN, providers });
  servers.push(server);
  await server.listen();
  return socketPath;
}

function ndjson(body: string): ExecuteStreamEvent[] {
  return body
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as ExecuteStreamEvent);
}

async function ensureSession(
  socketPath: string,
  sessionId: string,
  allowedTools: string[],
  options: { readOnly?: boolean } = {},
): Promise<void> {
  const response = await request(socketPath, TOOL_HOST_ENDPOINTS.ensure, {
    sessionId,
    workspaceRoot: workspace,
    allowedTools,
    ...(options.readOnly === true ? { readOnly: true } : {}),
  });
  expect(response.status).toBe(200);
}

function providerNames(provider: ToolProvider): string[] {
  return provider.tools().map((entry) => entry.name);
}

describe("workspace tool catalog", () => {
  it("owns exactly the migrated workspace tools", () => {
    const provider = createWorkspaceProvider({ includePython: true });
    expect(provider.name).toBe("workspace");
    
    expect(providerNames(provider)).toEqual([
      ...WORKSPACE_TOOL_IDS,
      "command.manage",
    ]);
  });

  it("publishes rpc manifest entries with the existing schemas", () => {
    const entries = workspaceManifest({ includePython: true });
    expect(entries.map((entry) => entry.name)).toEqual([...WORKSPACE_TOOL_IDS]);
    for (const entry of entries) {
      expect(entry.route).toBe("rpc");
      expect(entry.description.length).toBeGreaterThan(0);
      expect(entry.inputSchema).toMatchObject({ type: "object" });
      expect(["read", "write", "task"]).toContain(entry.mutability);
    }
    const read = entries.find((entry) => entry.name === "file.read");
    expect(read).toMatchObject({
      mutability: "read",
      category: "read",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
      },
    });
    const edit = entries.find((entry) => entry.name === "file.edit");
    expect(edit?.mutability).toBe("write");
    expect(edit?.inputSchema).toMatchObject({
      properties: {
        file_path: expect.anything(),
        old_string: expect.anything(),
        new_string: expect.anything(),
      },
    });
    const multi = entries.find((entry) => entry.name === "file.multi_edit");
    expect(multi?.mutability).toBe("write");
    expect(multi?.inputSchema).toMatchObject({
      properties: { file_path: expect.anything(), edits: expect.anything() },
    });
  });

  it.each(["file.edit", "file.multi_edit"])("tells the model to call file.read before %s", (name) => {
    const entry = workspaceManifest({ includePython: false }).find((tool) => tool.name === name);
    expect(entry?.description).toContain("after calling file.read on that path in this session");
  });

  it("omits python.run when no runtime resolves, like the fork registry", () => {
    const names = workspaceTools({ includePython: false }).map((tool) => tool.id);
    expect(names).not.toContain("python.run");
    expect(names).toContain("run");
  });

  it("owns workspace writes but never a tool that reads or writes session state", () => {
    const names = new Set(providerNames(createWorkspaceProvider({ includePython: true })));
    
    
    expect(names.has("file.write")).toBe(true);
    expect(names.has("file.delete")).toBe(true);
    for (const name of [
      "office.extract",
      "media.read",
      "memory.read",
      "task.create",
      "kanban.query",
    ]) {
      expect(names.has(name)).toBe(false);
    }
  });

  it("plugs into the host catalog as one owner per name", () => {
    const provider = createWorkspaceProvider({ includePython: true });
    const catalog = new ToolCatalog([provider]);
    
    
    const owned = [...WORKSPACE_TOOL_IDS, "command.manage"];
    expect(catalog.tools).toEqual([...owned].sort());
    const adapted = catalog.sessionProviders();
    
    
    const aliases = owned
      .map((id) => toModelToolName(id, true))
      .filter((alias) => !owned.includes(alias));
    expect(adapted.map((entry) => entry.name).sort()).toEqual(
      [...owned, ...aliases].sort(),
    );
    expect(() => new ToolCatalog([provider, provider])).toThrow(
      /duplicate tool name/,
    );
  });
});

describe("workspace provider over the tool host transport", () => {
  it("serves the manifest and executes a read", async () => {
    const provider = createWorkspaceProvider({ includePython: false });
    const socketPath = await startHost([provider]);
    await ensureSession(socketPath, "s_catalog", ["file.read"]);

    const manifest = await request(
      socketPath,
      `${TOOL_HOST_ENDPOINTS.manifest}?sessionId=s_catalog`,
    );
    expect(manifest.status).toBe(200);
    const listed = JSON.parse(manifest.body) as ToolManifestResponse;
    expect(listed).toMatchObject({
      ok: true,
      sessionId: "s_catalog",
      tools: [{ name: "file.read", route: "rpc", mutability: "read" }],
    });

    const executed = await request(socketPath, TOOL_HOST_ENDPOINTS.execute, {
      requestId: "req-read",
      sessionId: "s_catalog",
      runId: "run-1",
      callId: "call-read",
      tool: "file.read",
      input: { path: "hello.txt" },
      context: { workspaceRoot: workspace },
    });
    expect(executed.status).toBe(200);
    const events = ndjson(executed.body);
    expect(events).toHaveLength(1);
    const terminal = events[0]!;
    expect(terminal).toMatchObject({
      type: "result",
      ok: true,
      requestId: "req-read",
      isError: false,
    });
    if (terminal.type !== "result") throw new Error("unreachable");
    expect(terminal.result).toMatchObject({
      result: { path: "hello.txt", content: "hi\n" },
      displaySummary: expect.stringContaining("hello.txt"),
    });
  });

  it("answers async bash with a task id and collects it through command.manage", async () => {
    const provider = createWorkspaceProvider({ includePython: false });
    const socketPath = await startHost([provider]);
    await ensureSession(socketPath, "s_async", ["bash", "command.manage"]);

    const accepted = await request(socketPath, TOOL_HOST_ENDPOINTS.execute, {
      requestId: "req-async",
      sessionId: "s_async",
      runId: "run-1",
      callId: "call-async",
      tool: "bash",
      input: { command: "echo hello-async", async: true },
      context: { workspaceRoot: workspace },
    });
    expect(accepted.status).toBe(200);
    const ack = ndjson(accepted.body)[0]!;
    if (ack.type !== "result") throw new Error("unreachable");
    const acknowledged = ack.result as {
      result: { commandTaskId: string; state: string; async: boolean };
    };
    expect(acknowledged.result).toMatchObject({ state: "running", async: true });
    expect(acknowledged.result.commandTaskId).toMatch(/^cmd_/);

    
    const executed = await request(socketPath, TOOL_HOST_ENDPOINTS.execute, {
      requestId: "req-manage",
      sessionId: "s_async",
      runId: "run-1",
      callId: "call-manage",
      tool: "command.manage",
      input: {
        commandTaskId: acknowledged.result.commandTaskId,
        action: "wait",
        reason: "collect the async command result",
      },
      context: { workspaceRoot: workspace },
    });
    expect(executed.status).toBe(200);
    const terminal = ndjson(executed.body)[0]!;
    if (terminal.type !== "result") throw new Error("unreachable");
    expect(terminal.result).toMatchObject({
      result: {
        commandTaskId: acknowledged.result.commandTaskId,
        state: "settled",
        exitCode: 0,
        result: { stdout: "hello-async\n" },
      },
    });
  });

  it("refuses a write tool in a read-only call", async () => {
    const provider = createWorkspaceProvider({ includePython: false });
    const socketPath = await startHost([provider]);
    await ensureSession(socketPath, "s_catalog_ro", ["file.edit"], {
      readOnly: true,
    });

    const executed = await request(socketPath, TOOL_HOST_ENDPOINTS.execute, {
      requestId: "req-patch",
      sessionId: "s_catalog_ro",
      runId: "run-1",
      callId: "call-patch",
      tool: "file.edit",
      input: { file_path: "src/a.ts", old_string: "a", new_string: "b" },
      context: { readOnly: true },
    });
    expect(executed.status).toBe(200);
    const terminal = ndjson(executed.body)[0]!;
    expect(terminal).toMatchObject({ type: "result", ok: true, isError: true });
    if (terminal.type !== "result") throw new Error("unreachable");
    expect(terminal.result).toMatchObject({
      outcome: "denied",
      result: { code: "READ_ONLY_SESSION" },
    });
  });

  it("keeps a read-only session read-only when the call asks otherwise", async () => {
    const provider = createWorkspaceProvider({ includePython: false });
    const socketPath = await startHost([provider]);
    await ensureSession(socketPath, "s_catalog_ro2", ["file.edit"], {
      readOnly: true,
    });

    const executed = await request(socketPath, TOOL_HOST_ENDPOINTS.execute, {
      requestId: "req-patch2",
      sessionId: "s_catalog_ro2",
      runId: "run-1",
      callId: "call-patch2",
      tool: "file.edit",
      input: { file_path: "src/a.ts", old_string: "a", new_string: "b" },
      context: { readOnly: false },
    });
    expect(executed.status).toBe(200);
    const terminal = ndjson(executed.body)[0]!;
    expect(terminal).toMatchObject({ type: "result", ok: true, isError: true });
    if (terminal.type !== "result") throw new Error("unreachable");
    expect(terminal.result).toMatchObject({
      outcome: "denied",
      result: { code: "READ_ONLY_SESSION" },
    });
  });
});

describe("workspace provider protocol surface", () => {
  it("does not change the host protocol constant", () => {
    expect(TOOL_HOST_PROTOCOL).toBe("synax.tool-host.v1");
  });
});
