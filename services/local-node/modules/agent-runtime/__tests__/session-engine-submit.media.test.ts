import { afterEach, expect, it, vi } from "vitest";

const ASSET = "asset_00000000000000000000000000000000";

const state = vi.hoisted(() => ({
  asset: null as null | {
    id: string;
    projectId: string;
    filename: string;
    mediaType: string;
    size: number;
    sha256: string;
    createdAt: string;
  },
  read: [] as string[],
  session: { id: "s_1", projectId: "p_1", prompt: "", permissionRules: [] },
  imageInput: false,
  submitted: undefined as
    | {
        provider: { imageInput?: { mediaTypes: string[]; maxFileBytes: number } };
        input: {
          message: string;
          contentParts?: unknown[];
          messageSource?: string;
          references?: unknown[];
        };
      }
    | undefined,
  maxRequestBytes: 8 * 1024 * 1024,
}));

vi.mock("../media-assets.js", () => ({
  getAsset: (id: string) => {
    if (!state.asset || state.asset.id !== id)
      throw new Error("Media resource no longer exists.");
    return { ...state.asset };
  },
  readAsset: async (id: string) => {
    state.read.push(id);
    throw new Error("Submit must not read attachment bytes.");
  },
}));
vi.mock("../tool-registry.js", () => ({
  toolRegistry: { listForSession: () => [] },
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
    tools: [],
  }),
}));
vi.mock("../session-engine-lifecycle.js", () => ({
  SESSION_ENGINE_LOOP_KEY: "engineLoopId",
  SESSION_ENGINE_RUN_KEY: "sessionEngine",
  isActiveRunStatus: () => true,
  trackSessionEngineRun: () => {},
}));
vi.mock("../sidecar/runtime-facade.js", () => ({
  SESSION_PROTOCOL_VERSION: 1,
  runtimeFacade: {
    snapshotAuthoritative: async () => ({ epoch: "epoch_1", revision: 1 }),
    sessionSubmit: async (request: {
      input: { message: string; contentParts?: unknown[] };
      provider: { imageInput?: { mediaTypes: string[]; maxFileBytes: number } };
    }) => {
      state.submitted = request;
      return { runId: "run_1", loopId: "aloop_1" };
    },
    runPatch: async () => {},
    uiSnapshotAuthoritative: async () => ({ run: null }),
    listRunHistory: async () => [],
  },
}));
vi.mock("../../../infrastructure/llm-runtime/gateway.js", () => ({
  resolveGatewaySelection: async () => ({
    apiFormat: state.imageInput ? "anthropic" : "openai",
    providerId: "provider_1",
    modelId: state.imageInput ? "claude-sonnet-5-5-thinking" : "model_1",
    config: {},
    provider: { api: "https://example.invalid", env: [], npm: state.imageInput ? "@ai-sdk/anthropic" : "fake" },
    modelDef: {
      id: "claude-sonnet-5-5-thinking",
      contextLimit: 1_000_000,
      inputLimit: 902_500,
      reasoning: false,
      supportedReasoningEfforts: [],
      inputModalities: state.imageInput ? ["text", "image"] : ["text"],
    },
  }),
}));
vi.mock("../../../infrastructure/llm-runtime/model-output-limits.js", () => ({
  outputProtocolOptions: () => ({}),
  resolveMaxOutputTokens: () => 1024,
  resolveOutputReserve: (_model: unknown, _effort: unknown, limit?: number) => limit ?? 1024,
}));
vi.mock("../../../infrastructure/llm-runtime/thinking-mode-strategy.js", () => ({
  mapThinkingModeToReasoningEffort: () => undefined,
}));
vi.mock("../context-payload-budget.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../context-payload-budget.js")>();
  return { ...actual, resolveMaxRequestBytes: () => state.maxRequestBytes };
});
vi.mock("../runtime-recovery.js", () => ({
  currentRuntimeHostId: () => "host_1",
}));
vi.mock("../session-hooks.js", () => ({
  sessionHooks: { emit: async () => {} },
}));

import type { AgentRun } from "../contracts.js";
import { submitSessionEngineRun } from "../session-engine-submit.js";

afterEach(() => {
  state.asset = null;
  state.read = [];
  state.submitted = undefined;
  state.imageInput = false;
  state.maxRequestBytes = 8 * 1024 * 1024;
});

function asset(mediaType = "image/png", size = 3) {
  return {
    id: ASSET,
    projectId: "p_1",
    filename: "home.png",
    mediaType,
    size,
    sha256: "f".repeat(64),
    createdAt: "2026-11-18T00:00:00.000Z",
  };
}

async function submit(
  contentParts: unknown[],
  extra: Record<string, unknown> = {},
) {
  return submitSessionEngineRun({
    sessionId: "s_1",
    run: {
      id: "run_1",
      sessionId: "s_1",
      status: "queued",
      metadata: {},
    } as AgentRun,
    runtime: {
      version: 1,
      requestId: "req_1",
      inputHash: "hash_1",
      mode: "start",
      input: { message: "look", contentParts, ...extra },
      backendId: "native",
      workDir: "/tmp/ws",
      previousSessionStatus: "idle",
    } as never,
    requestId: "req_1",
  });
}

it.each([
  ["image", "image/png"],
  ["image", "image/bmp"],
  ["audio", "audio/mpeg"],
  ["video", "video/mp4"],
  ["file", "application/pdf"],
  ["file", "text/plain"],
  ["file", "application/zip"],
  ["file", "application/octet-stream"],
])("submits a %s attachment (%s) as a reference for a text-only model", async (type, mediaType) => {
  state.maxRequestBytes = 1024 * 1024;
  state.asset = asset(mediaType, 16 * 1024 * 1024);

  await submit([
    { type: "text", text: "look" },
    { type, assetId: ASSET },
  ]);

  expect(state.submitted?.input.contentParts).toEqual([
    { type: "text", text: "look" },
    {
      type,
      assetId: ASSET,
      filename: state.asset.filename,
      mediaType,
      size: state.asset.size,
    },
  ]);
  expect(state.read).toEqual([]);
  expect(state.submitted?.provider.imageInput).toBeUndefined();
});

it("passes Sonnet's native image capability while submitting only the asset reference", async () => {
  state.imageInput = true;
  state.asset = asset();
  await submit([{ type: "image", assetId: ASSET }]);

  expect(state.submitted?.provider.imageInput).toEqual({
    mediaTypes: ["image/png", "image/jpeg", "image/webp", "image/gif"],
    maxFileBytes: 5 * 1024 * 1024,
  });
  expect(state.submitted?.input.contentParts).toEqual([
    { type: "image", assetId: ASSET, filename: "home.png", mediaType: "image/png", size: 3 },
  ]);
  expect(state.read).toEqual([]);
});

it("submits the selected model's context window, input ceiling and requested output reserve", async () => {
  await submit([], { maxTokens: 64_000 });
  expect(state.submitted).toMatchObject({
    contextPolicy: { contextLimit: 1_000_000, inputLimit: 902_500, outputReserve: 64_000 },
  });
});

it("refuses a submit whose own text exceeds the frame", async () => {
  await expect(
    submit([{ type: "text", text: "x".repeat(1100 * 1024) }]),
  ).rejects.toMatchObject({ code: "SUBMIT_FRAME_TOO_LARGE", status: 413 });
  expect(state.submitted).toBeUndefined();
});

it("carries the gateway's message source into the submit", async () => {
  await submit([{ type: "text", text: "continue" }], {
    messageSource: "system_injection",
  });
  expect(state.submitted?.input.messageSource).toBe("system_injection");
});

it("carries the turn's references into the submit so the stored message keeps them", async () => {
  await submit([{ type: "text", text: "review the parser" }], {
    references: [
      { kind: "mcp", id: "serena" },
      { kind: "file", id: "src/parser.ts" },
    ],
  });

  expect(state.submitted?.input.references).toEqual([
    { kind: "mcp", id: "serena" },
    { kind: "file", id: "src/parser.ts" },
  ]);
});

it("stores the resolved reference labels instead of the raw ids", async () => {
  await submit([{ type: "text", text: "review the parser" }], {
    references: [{ kind: "mcp", id: "mcp-serena" }],
    referenceContext: {
      references: [{ kind: "mcp", id: "mcp-serena", label: "Serena" }],
      content: "",
      skillIds: [],
      mcpServerIds: ["mcp-serena"],
    },
  });

  expect(state.submitted?.input.references).toEqual([
    { kind: "mcp", id: "mcp-serena", label: "Serena" },
  ]);
});
