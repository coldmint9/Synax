









import { afterEach, expect, it, vi } from "vitest";
import type { RuntimeContentPart } from "../../agent-runtime/content-parts.js";

const state = vi.hoisted(() => ({
  enabled: true,
  metadata: {} as Record<string, unknown>,
  throwOnCheck: false,
  hydrate: vi.fn(async () => {}),
  submitAsync: vi.fn(async (..._args: unknown[]) => ({ run: { id: "run_1" }, reused: false })),
  
  summary: vi.fn(async () => {
    throw Object.assign(new Error("missing"), { code: "NOT_FOUND" });
  }),
}));


vi.mock("../../agent-runtime/session-engine-lifecycle.js", () => ({
  sessionEngineEnabled: async () => {
    if (state.throwOnCheck) throw new Error("sidecar handshake failed");
    return state.enabled;
  },
}));
vi.mock("../../agent-runtime/backends/backend-binding.js", () => ({
  resolveSessionBackend: () => ({ id: "native" }),
}));
vi.mock("../../agent-runtime/profile-service.js", () => ({
  profileService: { getForSession: () => ({ executionHost: "local" }) },
}));
vi.mock("../../agent-runtime/session-store.js", () => ({
  agentRuntimeStore: {
    getSession: () => ({ id: "s_flow", sessionMetadata: state.metadata }),
    hydrateSessionSummary: state.hydrate,
  },
}));
vi.mock("../../agent-runtime/run-coordinator.js", () => ({
  runCoordinator: { submitAsync: state.submitAsync },
}));

vi.mock("../../agent-runtime/root-session-service.js", () => ({
  createRootSession: vi.fn(),
  warmRootSession: vi.fn(),
}));
vi.mock("../../agent-runtime/sidecar/runtime-facade.js", () => ({
  runtimeFacade: { sessionSummaryAuthoritative: state.summary },
}));
vi.mock("../../agent-runtime/session-projection.js", () => ({
  normalizeAgentSessionStatus: (status: string) => status,
}));
vi.mock("../../agent-runtime/interaction-reply.js", () => ({
  replyAndContinueInteraction: vi.fn(),
}));
vi.mock("../../agent-runtime/runtime-bus.js", () => ({
  runtimeBus: { subscribe: () => () => {} },
}));
vi.mock("../../agent-runtime/session-environment.js", () => ({
  invalidateSessionEnvironment: vi.fn(),
}));
vi.mock("../../agent-runtime/permission-timeout-sweeper.js", () => ({
  retireExpiredPermission: vi.fn(),
}));

import { createRootSession } from "../../agent-runtime/root-session-service.js";
import { createAgentRuntimeFlowPort } from "../delivery-adapter.js";

afterEach(() => {
  state.metadata = {};
  state.enabled = true;
  state.throwOnCheck = false;
  state.hydrate.mockClear();
  state.submitAsync.mockClear();
  vi.mocked(createRootSession).mockClear();
});

function lastSubmit(): { input: unknown; options: { origin: string } } {
  const call = state.submitAsync.mock.calls.at(-1);
  if (!call) throw new Error("the flow turn was never submitted");
  return { input: call[1], options: call[4] as { origin: string } };
}

it("submits an eligible flow turn to the Rust session engine", async () => {
  const result = await createAgentRuntimeFlowPort().submit("s_flow", "做一个登录页", "flow:b1", {
    origin: "user",
    mode: "turn",
  });

  expect(result).toEqual({ runId: "run_1" });
  expect(state.submitAsync).toHaveBeenCalledWith(
    "s_flow",
    { message: "做一个登录页", messageSource: "user" },
    "flow:b1",
    "turn",
    { origin: "user" },
  );
});

it("drops role gates saved on an existing executor when its next turn starts", async () => {
  state.metadata = { flow: { role: "executor" }, permissionTier: "auto", permissionOverrides: { shell: "deny" } };
  await createAgentRuntimeFlowPort().submit("s_flow", "继续", "flow:legacy", { origin: "agent", mode: "turn" });
  expect(lastSubmit().input).toEqual({ message: "继续", permissionOverrides: {} });
});

it("submits a continue turn that carries no message to the engine", async () => {
  
  
  await createAgentRuntimeFlowPort().submit("s_flow", null, "flow-control:t1:once", {
    origin: "user",
    mode: "continue",
  });

  expect(state.submitAsync).toHaveBeenCalledWith("s_flow", {}, "flow-control:t1:once", "continue", {
    origin: "user",
  });
});

it("hands an attachment turn to the engine with its text first", async () => {
  const parts: RuntimeContentPart[] = [{ type: "image", assetId: "a_1" }];

  
  
  
  await expect(
    createAgentRuntimeFlowPort().submit(
      "s_flow",
      "看看这张图",
      "flow:b2",
      { origin: "user", mode: "turn" },
      parts,
    ),
  ).resolves.toEqual({ runId: "run_1" });
  expect(state.submitAsync).toHaveBeenCalledWith(
    "s_flow",
    {
      message: "看看这张图",
      messageSource: "user",
      contentParts: [{ type: "text", text: "看看这张图" }, ...parts],
    },
    "flow:b2",
    "turn",
    { origin: "user" },
  );
});

it("refuses a flow turn while the engine runtime is unavailable", async () => {
  state.enabled = false;

  await expect(
    createAgentRuntimeFlowPort().submit("s_flow", "你好", "flow:b3", {
      origin: "agent",
      mode: "turn",
    }),
  ).rejects.toMatchObject({ code: "SESSION_ENGINE_UNAVAILABLE" });
  expect(state.submitAsync).not.toHaveBeenCalled();
});

it("hydrates the session before the guard so a retried batch after a restart still reaches the engine", async () => {
  
  
  await createAgentRuntimeFlowPort().submit("s_flow", "继续处理", "flow:b5", {
    origin: "agent",
    mode: "turn",
  });

  expect(state.hydrate).toHaveBeenCalledWith("s_flow", true);
  expect(lastSubmit().options).toEqual({ origin: "agent" });
});

it("surfaces a guard failure instead of submitting the turn", async () => {
  state.throwOnCheck = true;

  await expect(
    createAgentRuntimeFlowPort().submit("s_flow", "你好", "flow:b4", {
      origin: "agent",
      mode: "turn",
    }),
  ).rejects.toThrow("sidecar handshake failed");
  expect(state.submitAsync).not.toHaveBeenCalled();
});

const created = (index: number): Record<string, unknown> =>
  vi.mocked(createRootSession).mock.calls[index]![0] as unknown as Record<string, unknown>;

it("opens a session in the workflow mode its thread resolved", async () => {
  await createAgentRuntimeFlowPort().createSession({
    sessionId: "s_flow_mode",
    projectId: "p_flow",
    profileId: "synax",
    prompt: "把登录页改成深色",
    metadata: { flow: { channelId: "ch", threadId: "t1" } },
    mode: "goal",
  });

  expect(created(0)).toMatchObject({ projectId: "p_flow", mode: "goal" });
});

it("falls back to the mode frozen in the config, and sends none when neither has one", async () => {
  const port = createAgentRuntimeFlowPort();
  const base = { projectId: "p_flow", profileId: "synax", prompt: "做", metadata: {} };

  await port.createSession({ ...base, sessionId: "s_flow_super", config: { mode: "super" } });
  expect(created(0)).toMatchObject({ mode: "super" });

  
  await port.createSession({ ...base, sessionId: "s_flow_plain", config: { permissionTier: "unrestricted" } });
  expect("mode" in created(1)).toBe(false);
});
