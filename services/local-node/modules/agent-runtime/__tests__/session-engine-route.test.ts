import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  available: true,
  backend: "native",
  executionHost: "local",
  missing: false,
}));

vi.mock("../session-engine-lifecycle.js", () => ({
  sessionEngineEnabled: async () => state.available,
}));
vi.mock("../backends/backend-binding.js", () => ({
  resolveSessionBackend: () => ({ id: state.backend }),
}));
vi.mock("../profile-service.js", () => ({
  profileService: {
    getForSession: () => ({ executionHost: state.executionHost }),
  },
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    getSession: () => {
      if (state.missing) throw new Error("not found");
      return { id: "s_1" };
    },
  },
}));

import { assertSessionEngineTurn } from "../session-engine-route.js";

afterEach(() => {
  state.available = true;
  state.backend = "native";
  state.executionHost = "local";
  state.missing = false;
});

const text = { contentParts: [{ type: "text" as const, text: "hi" }] };

it("accepts a plain turn of a native session", async () => {
  await expect(assertSessionEngineTurn("s_1", text)).resolves.toBeUndefined();
});

it("refuses the turn when the runtime handshake says the engine is unavailable", async () => {
  state.available = false;
  await expect(assertSessionEngineTurn("s_1", text)).rejects.toMatchObject({
    code: "SESSION_ENGINE_UNAVAILABLE",
    status: 503,
  });
});

it.each(["image", "audio", "video", "file"] as const)(
  "accepts a %s attachment reference without checking the model",
  async (type) => {
    await expect(
      assertSessionEngineTurn("s_1", {
        contentParts: [
          { type, assetId: "asset_00000000000000000000000000000000" },
        ],
      }),
    ).resolves.toBeUndefined();
  },
);

it("accepts a turn that releases a queued input", async () => {
  await expect(
    assertSessionEngineTurn("s_1", text, { queued: { id: "q_1" } }),
  ).resolves.toBeUndefined();
});

it("accepts a resume submit and a bare continue", async () => {
  await expect(
    assertSessionEngineTurn("s_1", text, { mode: "resume" }),
  ).resolves.toBeUndefined();
  await expect(
    assertSessionEngineTurn("s_1", {}, { mode: "continue" }),
  ).resolves.toBeUndefined();
});

it("refuses a session bound to an embedded host", async () => {
  state.executionHost = "embedded";
  await expect(assertSessionEngineTurn("s_1", text)).rejects.toMatchObject({
    code: "EMBEDDED_HOST_REQUIRED",
    status: 409,
  });
});

it("refuses a session bound to a removed external backend", async () => {
  state.backend = "external";
  await expect(assertSessionEngineTurn("s_1", text)).rejects.toMatchObject({
    code: "ENGINE_REMOVED",
    status: 400,
  });
});

it("leaves a session it cannot read to admission", async () => {
  state.missing = true;
  await expect(assertSessionEngineTurn("s_1", text)).resolves.toBeUndefined();
});
