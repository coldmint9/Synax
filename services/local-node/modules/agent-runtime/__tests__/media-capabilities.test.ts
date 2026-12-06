import { describe, expect, it } from "vitest";
import type { ResolvedModelSelection } from "../../../infrastructure/llm-runtime/types.js";
import { nativeInputCapabilities } from "../media-capabilities.js";






function importedSelection(input: {
  providerId: string;
  apiFormat: ResolvedModelSelection["apiFormat"];
  npm: string;
  inputModalities?: ResolvedModelSelection["modelDef"]["inputModalities"];
}): ResolvedModelSelection {
  const modelId = "custom-model";
  return {
    model: `${input.providerId}/${modelId}`,
    providerId: input.providerId,
    modelId,
    apiFormat: input.apiFormat,
    provider: {
      id: input.providerId,
      label: input.providerId,
      npm: input.npm,
      env: [],
      supported: true,
      models: [],
    },
    config: {
      providerId: input.providerId,
      apiKey: "fixture-key",
      baseUrl: "https://gateway.example.test/v1",
    },
    modelDef: {
      id: modelId,
      label: modelId,
      ...(input.inputModalities ? { inputModalities: input.inputModalities } : {}),
    },
  };
}

describe("imported provider media capabilities", () => {
  it.each([
    ["OpenAI chat", "openai", "@ai-sdk/openai-compatible"],
    ["OpenAI responses", "openai-responses", "@ai-sdk/open-responses"],
    ["Anthropic", "anthropic", "@ai-sdk/anthropic"],
  ] as const)(
    "accepts images for a %s model that declares image input",
    (_label, apiFormat, npm) => {
      const capability = nativeInputCapabilities(
        importedSelection({
          providerId: "custom-api:ccsw-abc12345",
          apiFormat,
          npm,
          inputModalities: ["text", "image"],
        }),
      );
      expect(capability.modalities).toContain("image");
      expect(capability.verified).toBe(true);
      expect(capability.status).toBe("verified");
      expect(capability.reason).toBeUndefined();
    },
  );

  it("keeps a model with no declaration on text-only input", () => {
    const capability = nativeInputCapabilities(
      importedSelection({
        providerId: "custom-api:manual",
        apiFormat: "openai",
        npm: "@ai-sdk/openai-compatible",
      }),
    );
    expect(capability.modalities).toEqual(["text"]);
    expect(capability.verified).toBe(false);
    expect(capability.status).toBe("undeclared");
  });
});
