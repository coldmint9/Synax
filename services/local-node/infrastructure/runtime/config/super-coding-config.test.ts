import { describe, expect, it } from "vitest";
import type { SuperCodingConfig } from "../../../../../packages/contracts/super-coding.js";
import type { ProviderDef } from "./config-types.js";
import { pruneSuperCodingConfig } from "./super-coding-config.js";

function provider(id: string, models: string[]): ProviderDef {
  return {
    id,
    label: id,
    status: "live",
    kind: "api",
    caps: { canFollowUp: true, canCancel: true },
    models: models.map((model) => ({ id: model, label: model })),
  };
}

function config(overrides: Partial<SuperCodingConfig> = {}): SuperCodingConfig {
  return {
    models: [],
    routes: [],
    defaultModel: "",
    maxNodes: 8,
    maxConcurrent: 5,
    ...overrides,
  };
}

const pool = (id: string) => ({ id, label: id, enabled: true, tags: [] });

describe("pruneSuperCodingConfig", () => {
  it("drops pool, routes and default whose provider no longer exists", () => {
    const pruned = pruneSuperCodingConfig(
      config({
        models: [pool("custom-api:live/deepseek-flash"), pool("custom-api:gone/opus")],
        routes: [
          { taskTypes: ["implement"], model: "custom-api:gone/opus" },
          { taskTypes: ["review"], model: "custom-api:live/deepseek-flash" },
        ],
        defaultModel: "custom-api:gone/fable",
      }),
      [provider("custom-api:live", ["deepseek-flash"])],
    );

    expect(pruned.models.map((model) => model.id)).toEqual([
      "custom-api:live/deepseek-flash",
    ]);
    expect(pruned.routes).toEqual([
      { taskTypes: ["review"], model: "custom-api:live/deepseek-flash" },
    ]);
    expect(pruned.defaultModel).toBe("");
  });

  it("drops a custom model deleted from its provider", () => {
    const pruned = pruneSuperCodingConfig(
      config({
        models: [pool("custom-api:live/removed"), pool("custom-api:live/kept")],
      }),
      [provider("custom-api:live", ["kept"])],
    );

    expect(pruned.models.map((model) => model.id)).toEqual([
      "custom-api:live/kept",
    ]);
  });

  it("leaves catalog-backed providers to the runtime resolver", () => {
    const stored = config({
      models: [pool("openai/gpt-6")],
      defaultModel: "openai/gpt-6",
    });

    expect(pruneSuperCodingConfig(stored, [provider("openai", [])])).toBe(stored);
  });

  it("returns the stored object when nothing is stale", () => {
    const stored = config({
      models: [pool("custom-api:live/deepseek-flash")],
      routes: [
        { taskTypes: ["implement"], model: "custom-api:live/deepseek-flash" },
      ],
      defaultModel: "custom-api:live/deepseek-flash",
    });

    expect(
      pruneSuperCodingConfig(stored, [
        provider("custom-api:live", ["deepseek-flash"]),
      ]),
    ).toBe(stored);
  });
});
