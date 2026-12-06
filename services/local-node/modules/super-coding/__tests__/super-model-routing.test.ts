import { describe, expect, it, vi } from "vitest";
import {
  resolveSuperModel,
  type SuperCodingConfig,
} from "../../../../../packages/contracts/super-coding.js";





const configState: { superCoding: SuperCodingConfig | undefined } = {
  superCoding: undefined,
};

vi.mock(
  "../../../infrastructure/runtime/config/config-store.js",
  () => ({
    getGlobalConfigForRuntime: () => ({
      superCoding: configState.superCoding,
    }),
  }),
);

const { createSuperRuntimeDeps } = await import("../super-runtime-adapter.js");

function model(id: string, enabled = true) {
  return { id, label: id, enabled, tags: [] };
}

function pool(overrides: Partial<SuperCodingConfig> = {}): SuperCodingConfig {
  return {
    models: [],
    routes: [],
    defaultModel: "",
    maxNodes: 8,
    maxConcurrent: 5,
    ...overrides,
  };
}

describe("super model routing", () => {
  it("uses the first matching route before the pool default", () => {
    const config = pool({
      models: [
        model("anthropic/claude-sonnet-4.5"),
        model("anthropic/claude-opus-4.5"),
        model("anthropic/claude-haiku-4.5"),
      ],
      routes: [
        { taskTypes: ["implement"], model: "anthropic/claude-sonnet-4.5" },
        { taskTypes: ["implement", "verify"], model: "anthropic/claude-opus-4.5" },
      ],
      defaultModel: "anthropic/claude-haiku-4.5",
    });

    expect(resolveSuperModel(config, "implement")).toEqual({
      model: "anthropic/claude-sonnet-4.5",
      source: "route",
    });
  });

  it("falls back to the pool default for an unrouted task type", () => {
    const config = pool({
      models: [
        model("anthropic/claude-sonnet-4.5"),
        model("anthropic/claude-haiku-4.5"),
      ],
      routes: [{ taskTypes: ["implement"], model: "anthropic/claude-sonnet-4.5" }],
      defaultModel: "anthropic/claude-haiku-4.5",
    });

    expect(resolveSuperModel(config, "review")).toEqual({
      model: "anthropic/claude-haiku-4.5",
      source: "default",
    });
  });

  it("skips a route whose model left the pool or was disabled", () => {
    const config = pool({
      models: [model("anthropic/claude-haiku-4.5"), model("anthropic/claude-sonnet-4.5", false)],
      routes: [
        { taskTypes: ["implement"], model: "custom-api:gone/claude-opus-5-5" },
        { taskTypes: ["implement"], model: "anthropic/claude-sonnet-4.5" },
      ],
      defaultModel: "anthropic/claude-haiku-4.5",
    });

    expect(resolveSuperModel(config, "implement")).toEqual({
      model: "anthropic/claude-haiku-4.5",
      source: "default",
    });
  });

  it("inherits when every route and the default name a stale model", () => {
    const config = pool({
      models: [model("custom-api:live/deepseek-flash")],
      routes: [
        { taskTypes: ["implement"], model: "custom-api:gone/claude-opus-5-5" },
      ],
      defaultModel: "custom-api:gone/claude-fable-5-2",
    });

    expect(resolveSuperModel(config, "implement")).toEqual({
      model: "",
      source: "inherit",
    });
  });

  it("inherits the session model when no pool is configured", () => {
    expect(resolveSuperModel(pool(), "implement")).toEqual({
      model: "",
      source: "inherit",
    });
  });

  it("routes nodes through the pool and inherits without one", () => {
    const deps = createSuperRuntimeDeps();

    configState.superCoding = undefined;
    expect(deps.modelFor("implement")).toBe("");
    expect(deps.modelFor("verify")).toBe("");

    configState.superCoding = pool({
      models: [
        model("anthropic/claude-sonnet-4.5"),
        model("anthropic/claude-haiku-4.5"),
      ],
      routes: [{ taskTypes: ["implement"], model: "anthropic/claude-sonnet-4.5" }],
      defaultModel: "anthropic/claude-haiku-4.5",
    });
    expect(deps.modelFor("implement")).toBe("anthropic/claude-sonnet-4.5");
    expect(deps.modelFor("verify")).toBe("anthropic/claude-haiku-4.5");
  });

  it("never hands a deleted model to a node", () => {
    const deps = createSuperRuntimeDeps();

    configState.superCoding = pool({
      models: [model("custom-api:live/deepseek-flash")],
      routes: [
        { taskTypes: ["implement"], model: "custom-api:gone/claude-opus-5-5" },
      ],
      defaultModel: "custom-api:gone/claude-fable-5-2",
    });
    expect(deps.modelFor("implement")).toBe("");
  });
});
