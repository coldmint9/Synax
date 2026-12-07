import { afterEach, expect, it, vi } from "vitest";
import type { SessionSubmitContext } from "../sidecar/runtime-facade.js";


type Prepared = {
  name: string;
  runtimeName: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

const state = vi.hoisted(() => ({
  prepared: [] as Prepared[],
  runtimeSections: [] as string[],
  permissionRules: [] as Array<{ gate: string; pattern: string; action: string }>,
  submitted: undefined as
    | {
        tools: Array<{ name: string; route: string }>;
        policy: { unrestricted?: boolean };
        context: SessionSubmitContext;
      }
    | undefined,
}));

vi.mock("../tool-registry.js", () => ({
  toolRegistry: {
    listForSession: () => [
      { id: "file.read", category: "read", mutability: "read" },
      { id: "file.write", category: "write", mutability: "write" },
      { id: "mcp.builtin-synax-browser.navigate", category: "mcp", mutability: "write" },
      { id: "session.list", category: "task", mutability: "task" },
    ],
  },
}));
vi.mock("../media-assets.js", () => ({
  getAsset: () => {
    throw new Error("no asset expected");
  },
  readAsset: async () => Buffer.alloc(0),
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    getSession: () => ({
      id: "s_1",
      projectId: "p_1",
      prompt: "",
      permissionRules: state.permissionRules,
    }),
    tryGetSession: () => ({ id: "s_1" }),
    flushSession: async () => {},
    acceptRunProjection: () => {},
    updateSession: () => {},
    listRuns: () => [],
  },
}));
vi.mock("../native-step-context.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buildNativeStepContext: async () => ({
    systemPrompt: "system",
    runtimeSections: state.runtimeSections,
    tools: state.prepared,
  }),
}));
vi.mock("../session-engine-lifecycle.js", () => ({
  SESSION_ENGINE_LOOP_KEY: "engineLoopId",
  SESSION_ENGINE_RUN_KEY: "sessionEngine",
  isActiveRunStatus: () => false,
  trackSessionEngineRun: () => {},
}));
vi.mock("../sidecar/runtime-facade.js", () => ({
  SESSION_PROTOCOL_VERSION: 1,
  runtimeFacade: {
    snapshotAuthoritative: async () => ({ epoch: "epoch_1", revision: 1 }),
    sessionSubmit: async (request: {
      tools: Array<{ name: string; route: string }>;
      policy: { unrestricted?: boolean };
      context: SessionSubmitContext;
    }) => {
      state.submitted = request;
      return { runId: "run_1", loopId: "aloop_1" };
    },
    runPatch: async () => {},
    uiSnapshotAuthoritative: async () => ({ run: null }),
    listRunHistory: async () => [],
  },
}));
vi.mock("../../infrastructure/llm-runtime/gateway.js", () => ({
  resolveGatewaySelection: async () => ({
    apiFormat: "openai",
    providerId: "provider_1",
    modelId: "model_1",
    config: {},
    provider: { api: "https://example.invalid", env: [], npm: "fake" },
    modelDef: { reasoning: false, supportedReasoningEfforts: [] },
  }),
}));
vi.mock("../../infrastructure/llm-runtime/model-output-limits.js", () => ({
  outputProtocolOptions: () => ({}),
  resolveMaxOutputTokens: () => 1024,
  resolveOutputReserve: (_model: unknown, _effort: unknown, limit?: number) => limit ?? 1024,
}));
vi.mock("../../infrastructure/llm-runtime/thinking-mode-strategy.js", () => ({
  mapThinkingModeToReasoningEffort: () => undefined,
}));
vi.mock("../context-payload-budget.js", () => ({
  mediaBudgetBytes: () => 1024,
  resolveMaxRequestBytes: () => 8 * 1024 * 1024,
}));
vi.mock("../runtime-recovery.js", () => ({
  currentRuntimeHostId: () => "host_1",
}));
vi.mock("../session-hooks.js", () => ({
  sessionHooks: { emit: async () => {} },
}));

import type { AgentRun } from "../contracts.js";
import { submitSessionEngineRun } from "../session-engine-submit.js";

const envKeys = [
  "SYNAX_DEPLOYMENT",
  "SYNAX_TOOL_HOST_GATEWAY_URL",
  "SYNAX_TOOL_HOST_GATEWAY_TOOLS",
] as const;
const priorEnv = new Map(envKeys.map((key) => [key, process.env[key]]));

afterEach(() => {
  state.submitted = undefined;
  state.prepared = [];
  state.runtimeSections = [];
  state.permissionRules = [];
  for (const [key, value] of priorEnv)
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
});

function tool(runtimeName: string): Prepared {
  return { name: runtimeName, runtimeName, description: runtimeName, inputSchema: {} };
}

async function submit() {
  state.prepared = [
    tool("file.read"),
    tool("file.write"),
    tool("mcp.builtin-synax-browser.navigate"),
    tool("session.list"),
    tool("computer.use"),
    tool("mcp.custom.search"),
    tool("project_only_tool"),
  ];
  await submitSessionEngineRun({
    sessionId: "s_1",
    run: { id: "run_1", sessionId: "s_1", status: "queued", metadata: {} } as AgentRun,
    runtime: {
      version: 1,
      requestId: "req_1",
      inputHash: "hash_1",
      mode: "start",
      input: { message: "hello" },
      backendId: "native",
      workDir: "/tmp/ws",
      previousSessionStatus: "idle",
    } as never,
    requestId: "req_1",
  });
  return new Map((state.submitted?.tools ?? []).map((entry) => [entry.name, entry.route]));
}

it("declares the authority default locally, including the device tool", async () => {
  delete process.env.SYNAX_DEPLOYMENT;
  delete process.env.SYNAX_TOOL_HOST_GATEWAY_URL;
  delete process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS;
  const routes = await submit();

  expect(routes.get("file.read")).toBe("native");
  expect(routes.get("file.write")).toBe("rpc");
  expect(routes.get("mcp.builtin-synax-browser.navigate")).toBe("rpc");
  expect(routes.get("session.list")).toBe("rpc");
  expect(routes.get("computer.use")).toBe("rpc");
  expect(routes.get("mcp.custom.search")).toBe("rpc");
  
  expect(routes.has("project_only_tool")).toBe(false);
});

it("sends changing runtime sections separately from the frozen system prompt", async () => {
  state.runtimeSections = ["Git snapshot", "Run state", "Memory recall"];
  await submit();

  expect(state.submitted?.context).toMatchObject({
    systemPrompt: "system",
    runtimeReminder: "<system-reminder>\nGit snapshot\nRun state\nMemory recall\n</system-reminder>",
  });
});

it("sends the unrestricted tier with the engine policy", async () => {
  state.permissionRules = [
    { gate: "*", pattern: "*", action: "allow" },
  ];
  await submit();
  expect(state.submitted?.policy.unrestricted).toBe(true);

  state.permissionRules = [
    { gate: "approval_mode", pattern: "auto", action: "ask" },
    { gate: "shell", pattern: "read", action: "allow" },
  ];
  await submit();
  expect(state.submitted?.policy.unrestricted).toBe(false);
});

it("drops an authority tool the host allowlist omits", async () => {
  delete process.env.SYNAX_DEPLOYMENT;
  process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = JSON.stringify(["computer.use"]);
  const withDevice = await submit();

  expect(withDevice.get("computer.use")).toBe("rpc");
  expect(withDevice.has("session.list")).toBe(false);

  process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = JSON.stringify(["session.list"]);
  const withoutDevice = await submit();

  expect(withoutDevice.get("session.list")).toBe("rpc");
  expect(withoutDevice.has("computer.use")).toBe(false);
  expect(withoutDevice.get("file.read")).toBe("native");
});

it("drops authority tools on a cloud deployment without a gateway callback", async () => {
  process.env.SYNAX_DEPLOYMENT = "cloud";
  delete process.env.SYNAX_TOOL_HOST_GATEWAY_URL;
  delete process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS;
  const routes = await submit();

  expect(routes.get("file.read")).toBe("native");
  expect(routes.get("file.write")).toBe("rpc");
  expect(routes.has("mcp.builtin-synax-browser.navigate")).toBe(false);
  expect(routes.has("session.list")).toBe(false);
  expect(routes.has("computer.use")).toBe(false);
});

it("declares allowlisted authority tools on cloud but never the device tool", async () => {
  process.env.SYNAX_DEPLOYMENT = "cloud";
  process.env.SYNAX_TOOL_HOST_GATEWAY_URL = "https://gateway.example/tools";
  process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = JSON.stringify([
    "session.list",
    "computer.use",
  ]);
  const routes = await submit();

  expect(routes.get("session.list")).toBe("rpc");
  expect(routes.has("computer.use")).toBe(false);
});
