import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { clearBusinessTestData, ensureTestRuntime } from "../../../../test-fixtures/rust-runtime.js";
import { DATA_ROOT } from "../../runtime/env.js";
import { updateGlobalConfig } from "../../runtime/config/config-store.js";
import { mcpClientManager as manager } from "../mcp-client-manager.js";

let tempDir = "";
const projectsFile = path.join(DATA_ROOT, "projects.json");

beforeAll(async () => {
  vi.stubEnv("CONFIG_ENCRYPTION_KEY", "unit-test-mcp-secret");
  await ensureTestRuntime();
});
afterAll(() => { vi.unstubAllEnvs(); });

beforeEach(async () => {
  await clearBusinessTestData();
  updateGlobalConfig({ mcpServers: [] }, "test");
  tempDir = fs.mkdtempSync(path.join(DATA_ROOT, "mcp-case-"));
});

afterEach(() => {
  manager.closeAll();
  fs.rmSync(projectsFile, { force: true });
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = "";
});

const fixturePath = fileURLToPath(
  new URL("./fixtures/fake-mcp-server.mjs", import.meta.url),
);

describe("mcp client manager", () => {
  it("does not warm up or invoke a disabled server, even if a session still selects it", async () => {
    updateGlobalConfig({ mcpServers: [{ id: "disabled", name: "Disabled", command: process.execPath, args: [fixturePath], enabled: false }] }, "test");
    await manager.warmup(["disabled"]);
    expect(manager.getCachedTools("disabled")).toEqual([]);
    expect(await manager.callTool("disabled", "echo", {})).toMatchObject({ ok: false, error: expect.stringContaining("已关闭") });
  });

  it("probes a stdio server and lists its tools", async () => {
    const result = await manager.probe({
      id: "fixture",
      name: "Fixture",
      command: process.execPath,
      args: [fixturePath],
    });
    expect(result.ok).toBe(true);
    expect(result.tools.map((t) => t.name)).toContain("echo");
  }, 15000);

  it("warmup + callTool against a configured server", async () => {
    updateGlobalConfig(
      {
        mcpServers: [
          {
            id: "fixture",
            name: "Fixture",
            command: process.execPath,
            args: [fixturePath],
            env: { MCP_FIXTURE: "1" },
          },
        ],
      },
      "tester",
    );

    await manager.warmup(["fixture"]);
    expect(manager.getCachedTools("fixture").map((t) => t.name)).toContain(
      "echo",
    );

    const call = await manager.callTool("fixture", "echo", {
      text: "hello mcp",
    });
    expect(call.ok).toBe(true);
    expect(call.text).toContain("hello mcp");
  }, 20000);

  it("returns a failure when the server command does not exist", async () => {
    const result = await manager.probe({
      id: "missing",
      name: "Missing",
      command: "/definitely/not/a/real/bin/xyz",
      args: [],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  }, 15000);
});

it("returns actionable errors for invalid cwd and relative executables", async () => {
  const invalidCwd = await manager.probe({
    id: "bad-cwd",
    name: "Bad cwd",
    command: process.execPath,
    cwd: path.join(tempDir, "missing"),
  });
  expect(invalidCwd).toMatchObject({
    ok: false,
    error: expect.stringContaining("MCP working directory"),
  });
  const invalidCommand = await manager.probe({
    id: "relative",
    name: "Relative",
    command: "./Plugin.app/server",
    cwd: tempDir,
  });
  expect(invalidCommand).toMatchObject({
    ok: false,
    error: expect.stringContaining("MCP executable"),
  });
});

it("starts the same global MCP server in each project's own working directory", async () => {
  const roots = ["one", "two"].map((id) => ({
    id,
    source: { localPath: path.join(tempDir, id) },
  }));
  fs.writeFileSync(
    projectsFile,
    JSON.stringify({ items: roots }),
  );
  updateGlobalConfig(
    {
      mcpServers: [
        {
          id: "shared",
          name: "Shared",
          command: process.execPath,
          args: [fixturePath],
        },
      ],
    },
    "tester",
  );
  for (const project of roots) {
    fs.mkdirSync(project.source.localPath);
    await manager.warmup(["shared"], project.id);
    expect(
      manager.getCachedTools("shared", project.id).map((t) => t.name),
    ).toContain("echo");
  }
  for (const project of roots) {
    const result = await manager.callTool(
      "shared",
      "echo",
      { inspectCwd: true },
      project.id,
    );
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.text).cwd).toBe(
      fs.realpathSync(project.source.localPath),
    );
  }
  expect(manager.getCachedTools("shared")).toEqual([]);
}, 20000);
