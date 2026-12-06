import { beforeEach, describe, expect, it, vi } from "vitest";



vi.mock("../../../infrastructure/llm-runtime/provider-check.js", () => ({
  assertLlmProviderConfigured: () => {},
}));

import { createSessionRequestSchema } from "../contracts.js";
import { createRootSession } from "../root-session-service.js";
import { sessionModeMetadata } from "../session-mode.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { runtimeFacade } from "../sidecar/runtime-facade.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { workflowMode } from "../workflow-mode.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";

const baseRequest = {
  projectId: "project-alpha",
  profileId: "synax",
  prompt: "Ship the fix",
};

function create(mode?: "chat" | "goal" | "super") {
  return createRootSession({ ...baseRequest, ...(mode ? { mode } : {}) });
}

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  vi.spyOn(runtimeFacade, "ensureUiProjection").mockResolvedValue();
});

describe("createSessionRequestSchema mode", () => {
  it("stays optional, so existing callers keep creating sessions", () => {
    expect(createSessionRequestSchema.parse(baseRequest).mode).toBeUndefined();
  });

  it.each(["chat", "goal", "super"] as const)("accepts %s", (mode) => {
    expect(createSessionRequestSchema.parse({ ...baseRequest, mode }).mode).toBe(mode);
  });

  it("rejects a mode outside the runtime's three workflows", () => {
    expect(createSessionRequestSchema.safeParse({ ...baseRequest, mode: "plan" }).success).toBe(false);
  });
});

describe("createRootSession mode", () => {
  it("records the requested mode on the new session", async () => {
    const session = await create("super");
    expect(session.sessionMetadata?.mode).toBe("super");
    expect(store.getSession(session.id).sessionMetadata?.mode).toBe("super");
  });

  it("gives a goal session an active goal built from its prompt", async () => {
    const session = await create("goal");
    expect(session.sessionMetadata?.mode).toBe("goal");
    expect(session.sessionMetadata?.goal).toMatchObject({ version: 2, objective: baseRequest.prompt, status: "active", doneWhen: null, rounds: 0 });
    expect(workflowMode(session)).toBe("goal");
  });

  it("keeps a session without a requested mode on chat", async () => {
    const session = await create();
    expect(session.sessionMetadata?.mode).toBeUndefined();
    expect(session.sessionMetadata?.goal).toBeUndefined();
    expect(workflowMode(session)).toBe("chat");
  });
});

describe("sessionModeMetadata", () => {
  it("is the one rule a runtime switch and a new session both write, and never invents a goal", () => {
    expect(sessionModeMetadata("chat")).toEqual({ mode: "chat", pendingMode: null });
    expect(sessionModeMetadata("goal")).toEqual({ mode: "goal", pendingMode: null });
  });
});
