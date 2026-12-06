import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  executorInput,
  resetAgentRuntimeFixtures,
} from "../../../modules/agent-runtime/__tests__/agent-runtime-fixtures.js";
import { agentRuntimeStore } from "../../../modules/agent-runtime/session-store.js";
import { agentSessionRuntime } from "../../../modules/agent-runtime/session-runtime.js";

vi.mock("../../../infrastructure/llm-runtime/provider-check.js", () => ({
  assertLlmProviderConfigured: vi.fn(),
}));
vi.mock("../../../infrastructure/llm-runtime/gateway.js", () => ({
  createGatewayStream: vi.fn(),
  createGatewayStreamForSelection: vi.fn(),
  resolveGatewaySelection: vi.fn(async () => ({
    providerId: "fixture",
    modelId: "model",
    apiFormat: "openai",
    provider: { id: "fixture", label: "Fixture", models: [], npm: "@ai-sdk/openai-compatible" },
    modelDef: { id: "model", label: "Model" },
    config: { providerId: "fixture", apiKey: "local", baseUrl: "http://localhost:9" },
  })),
}));

beforeEach(resetAgentRuntimeFixtures);

describe("rejected first turn", () => {
  it("settles the empty draft session that a composer created before this submit", async () => {
    const session = agentSessionRuntime.create(executorInput);
    
    expect(session.status).toBe("running");
    const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
    const response = await agentRuntimeRoutes.request(
      `http://localhost/sessions/${session.id}/runs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          mode: "turn",
          message: "分析一下",
          
          contentParts: [
            { type: "text", text: "分析一下" },
            { type: "image", assetId: "asset_00000000000000000000000000000000" },
          ],
        }),
      },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "MEDIA_NOT_FOUND" });
    
    const settled = agentRuntimeStore.getSession(session.id);
    expect(settled.status).toBe("failed");
    expect(settled.activeRunId).toBeNull();
    expect(settled.blockedReason).toBeTruthy();
  });
});
