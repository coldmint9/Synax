import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  registered: [] as Array<{
    id: string;
    category: string;
    internalGate?: string;
  }>,
  prepared: [] as Array<{ name: string; runtimeName: string }>,
  session: undefined as unknown,
  submitted: undefined as
    | { policy: Record<string, unknown> }
    | undefined,
  tracked: [] as string[],
}));

vi.mock("../tool-registry.js", () => ({
  toolRegistry: { listForSession: () => state.registered },
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    getSession: () => state.session,
    tryGetSession: () => state.session,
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
    runtimeSections: [],
    tools: state.prepared,
  }),
}));
vi.mock("../session-engine-lifecycle.js", () => ({
  SESSION_ENGINE_LOOP_KEY: "engineLoopId",
  SESSION_ENGINE_RUN_KEY: "sessionEngine",
  isActiveRunStatus: () => true,
  trackSessionEngineRun: (_sessionId: string, runId: string) => {
    state.tracked.push(runId);
  },
}));
vi.mock("../sidecar/runtime-facade.js", () => ({
  SESSION_PROTOCOL_VERSION: 3,
  runtimeFacade: {
    snapshotAuthoritative: async () => ({ epoch: "epoch_1", revision: 1 }),
    sessionSubmit: async (request: { policy: Record<string, unknown> }) => {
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
  resolveMaxRequestBytes: () => 1024,
}));
vi.mock("../runtime-recovery.js", () => ({
  currentRuntimeHostId: () => "host_1",
}));
vi.mock("../session-hooks.js", () => ({
  sessionHooks: { emit: async () => {} },
}));

import type { AgentRun, AgentSession, PermissionRule } from "../contracts.js";
import { permissionRulesForTier } from "../permission-tiers.js";
import { sessionEngineApproval } from "../session-engine-approval.js";
import { submitSessionEngineRun } from "../session-engine-submit.js";

afterEach(() => {
  state.registered = [];
  state.prepared = [];
  state.session = undefined;
  state.submitted = undefined;
  state.tracked = [];
});

function session(rules: PermissionRule[]): AgentSession {
  return { id: "s_1", permissionRules: rules } as AgentSession;
}


const deleteTool = { id: "file.delete", category: "write", internalGate: "delete" };
const readTool = { id: "file.read", category: "read", internalGate: "none" };

it("projects a gate onto the model-facing names the engine sees", () => {
  state.registered = [readTool, deleteTool];
  const tools = [
    { name: "file.read", runtimeName: "file.read" },
    { name: "file.delete", runtimeName: "file.delete" },
  ];

  expect(sessionEngineApproval(session(permissionRulesForTier("auto")), tools)).toEqual({
    approval: "onRisk",
    rules: [
      { pattern: "file.delete", action: "ask" },
      { pattern: "file.read", action: "allow" },
    ],
  });
});

it("never projects an operation-scoped rule as allow", () => {
  state.registered = [{ id: "bash", category: "shell", internalGate: "shell" }];
  
  const rules: PermissionRule[] = [
    { gate: "shell", pattern: "read", action: "allow" },
    { gate: "shell", pattern: "write", action: "ask" },
  ];
  expect(sessionEngineApproval(session(rules))).toEqual({
    approval: "onRisk",
    rules: [{ pattern: "bash", action: "ask" }],
  });
});

it("denies a gate whose every operation is denied", () => {
  state.registered = [{ id: "bash", category: "shell", internalGate: "shell" }];
  const rules: PermissionRule[] = [
    { gate: "shell", pattern: "read", action: "deny" },
    { gate: "shell", pattern: "write", action: "deny" },
  ];
  expect(sessionEngineApproval(session(rules))).toEqual({
    approval: "onRisk",
    rules: [{ pattern: "bash", action: "deny" }],
  });
});

it("collapses a rule set that decides every tool the same way", () => {
  state.registered = [readTool, deleteTool];
  expect(
    sessionEngineApproval(session(permissionRulesForTier("unrestricted"))),
  ).toEqual({
    approval: "never",
    rules: [{ pattern: "*", action: "allow" }],
  });
});

it("applies the last matching rule, as the Node policy does", () => {
  state.registered = [{ id: "file.write", category: "write", internalGate: "write" }];
  const rules: PermissionRule[] = [
    { gate: "write", pattern: "*", action: "allow" },
    { gate: "write", pattern: "*", action: "deny" },
  ];
  expect(sessionEngineApproval(session(rules))).toEqual({
    approval: "onRisk",
    rules: [{ pattern: "file.write", action: "deny" }],
  });
});

it("uses the name the model calls, not the registry id", () => {
  state.registered = [deleteTool];
  const rules: PermissionRule[] = [
    { gate: "delete", pattern: "*", action: "ask" },
  ];
  expect(
    sessionEngineApproval(session(rules), [
      { name: "file_delete", runtimeName: "file.delete" },
    ]),
  ).toEqual({
    approval: "onRisk",
    rules: [{ pattern: "file_delete", action: "ask" }],
  });
});

it("carries the policy projection and the unattended flag with the submit", async () => {
  const rules: PermissionRule[] = [
    { gate: "approval_mode", pattern: "auto", action: "ask" },
    { gate: "read", pattern: "*", action: "allow" },
    { gate: "delete", pattern: "*", action: "deny" },
  ];
  state.session = {
    id: "s_1",
    projectId: "p_1",
    prompt: "",
    permissionRules: rules,
  };
  state.registered = [readTool, deleteTool];
  state.prepared = [
    { name: "file.read", runtimeName: "file.read" },
    { name: "file.delete", runtimeName: "file.delete" },
  ];

  await submitSessionEngineRun({
    sessionId: "s_1",
    run: { id: "run_1", sessionId: "s_1", status: "queued", metadata: {} } as AgentRun,
    runtime: {
      version: 1,
      requestId: "req_1",
      inputHash: "hash_1",
      mode: "start",
      input: { message: "hi" },
      backendId: "native",
      workDir: "/tmp/ws",
      previousSessionStatus: "idle",
    } as never,
    requestId: "req_1",
    unattended: true,
  });

  expect(state.submitted?.policy).toEqual({
    workspaceRoot: "/tmp/ws",
    access: "workspaceWrite",
    unrestricted: false,
    approval: "onRisk",
    rules: [
      { pattern: "file.delete", action: "deny" },
      { pattern: "file.read", action: "allow" },
    ],
    unattended: true,
  });
});

it("sends no unattended flag for an attended run", async () => {
  state.session = { id: "s_1", projectId: "p_1", prompt: "", permissionRules: [] };
  await submitSessionEngineRun({
    sessionId: "s_1",
    run: { id: "run_1", sessionId: "s_1", status: "queued", metadata: {} } as AgentRun,
    runtime: {
      version: 1,
      requestId: "req_1",
      inputHash: "hash_1",
      mode: "start",
      input: { message: "hi" },
      backendId: "native",
      workDir: "/tmp/ws",
      previousSessionStatus: "idle",
    } as never,
    requestId: "req_1",
  });

  expect(state.submitted?.policy).not.toHaveProperty("unattended");
  expect(state.submitted?.policy).toMatchObject({ approval: "onRisk" });
});

it("leaves integration tools to their declared mutability", () => {
  
  
  
  
  
  const rules = permissionRulesForTier("auto");
  expect(rules.some((rule) => rule.gate === "mcp")).toBe(false);
  expect(rules.some((rule) => rule.gate === "approval_mode")).toBe(true);
});

it("keeps an unattended child answerable while its session can be opened", async () => {
  state.session = {
    id: "s_1",
    projectId: "p_1",
    prompt: "",
    permissionRules: [],
    parentSessionId: "s_parent",
    sessionMetadata: {},
  };
  
  
  state.registered = [{ id: "file.read", category: "read", internalGate: "none" }];
  state.prepared = [{ name: "file.read", runtimeName: "file.read" }];
  await submitSessionEngineRun({
    sessionId: "s_1",
    run: { id: "run_1", sessionId: "s_1", status: "queued", metadata: {} } as AgentRun,
    runtime: {
      version: 1,
      requestId: "req_1",
      inputHash: "hash_1",
      mode: "start",
      input: { message: "hi" },
      backendId: "native",
      workDir: "/tmp/ws",
      previousSessionStatus: "idle",
    } as never,
    requestId: "req_1",
    unattended: true,
  });

  expect(state.submitted?.policy).toMatchObject({ unattended: true });
  expect(state.submitted?.policy).not.toHaveProperty("answerable");
});

it("marks a run unanswerable only when its session can no longer be opened", async () => {
  state.session = {
    id: "s_1",
    projectId: "p_1",
    prompt: "",
    permissionRules: [],
    sessionMetadata: { archivedAt: "2026-01-01T00:00:00.000Z" },
  };
  await submitSessionEngineRun({
    sessionId: "s_1",
    run: { id: "run_1", sessionId: "s_1", status: "queued", metadata: {} } as AgentRun,
    runtime: {
      version: 1,
      requestId: "req_1",
      inputHash: "hash_1",
      mode: "start",
      input: { message: "hi" },
      backendId: "native",
      workDir: "/tmp/ws",
      previousSessionStatus: "idle",
    } as never,
    requestId: "req_1",
    unattended: true,
  });

  expect(state.submitted?.policy).toMatchObject({
    unattended: true,
    answerable: false,
  });
});
