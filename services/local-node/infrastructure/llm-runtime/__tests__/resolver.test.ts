import { describe, expect, it } from "vitest";
import { mergeProviderConfig, resolveLlmSelection, resolveProviderApiFormat } from "../resolver.js";
import type { RuntimeCatalog } from "../types.js";
import type {
  GlobalConfig,
  ProjectConfig,
} from "../../runtime/config/config-types.js";

const catalog: RuntimeCatalog = {
  fetchedAt: "2026-05-13T00:00:00.000Z",
  source: "snapshot",
  providers: [
    {
      id: "openai",
      label: "OpenAI",
      supported: true,
      env: ["OPENAI_API_KEY"],
      models: [
        { id: "gpt-4o-mini", label: "GPT-4o Mini", isDefault: true },
        { id: "gpt-4o", label: "GPT-4o" },
      ],
    },
    {
      id: "anthropic",
      label: "Anthropic",
      supported: true,
      env: ["ANTHROPIC_API_KEY"],
      models: [
        {
          id: "claude-3-5-sonnet-latest",
          label: "Claude 3.5 Sonnet",
          isDefault: true,
        },
        { id: "claude-3-5-haiku-latest", label: "Claude 3.5 Haiku" },
      ],
    },
    {
      id: "unsupported",
      label: "Unsupported",
      supported: false,
      env: [],
      models: [{ id: "default", label: "Default", isDefault: true }],
    },
  ],
};

function createGlobalConfig(overrides?: Partial<GlobalConfig>): GlobalConfig {
  return {
    version: 1,
    providers: [
      {
        id: "opencode-acp",
        label: "OpenCode ACP",
        status: "live",
        kind: "acp",
        caps: { canFollowUp: true, canCancel: true },
        models: [
          {
            id: "opencode-default",
            label: "OpenCode Default",
            isDefault: true,
          },
        ],
      },
      {
        id: "openai",
        label: "OpenAI",
        status: "live",
        kind: "api",
        caps: { canFollowUp: true, canCancel: true },
        models: [{ id: "gpt-4o-mini", label: "GPT-4o Mini", isDefault: true }],
      },
      {
        id: "anthropic",
        label: "Anthropic",
        status: "live",
        kind: "api",
        caps: { canFollowUp: true, canCancel: true },
        models: [
          {
            id: "claude-3-5-sonnet-latest",
            label: "Claude 3.5 Sonnet",
            isDefault: true,
          },
        ],
      },
      {
        id: "unsupported",
        label: "Unsupported",
        status: "live",
        kind: "api",
        caps: { canFollowUp: true, canCancel: true },
        models: [{ id: "default", label: "Default", isDefault: true }],
      },
    ],
    defaultProviderId: "opencode-acp",
    defaultApiProviderId: "openai",
    enabledAcpProviderIds: ["opencode-acp"],
    providerConnections: {
      openai: {
        providerId: "openai",
        baseUrl: "https://api.openai.com/v1",
        extra: {
          kind: "api",
          apiFormat: "openai",
          model: "gpt-4o-mini",
        },
      },
      anthropic: {
        providerId: "anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        extra: {
          kind: "api",
          apiFormat: "anthropic",
          model: "claude-3-5-sonnet-latest",
        },
      },
      unsupported: {
        providerId: "unsupported",
        baseUrl: "https://unsupported.example/v1",
        extra: {
          kind: "api",
          apiFormat: "openai",
          model: "default",
        },
      },
    },
    limits: {
      maxAgentsPerProject: 10,
      agentTimeoutMs: 300_000,
    },
    mcpServers: [],
    webSearch: {
      routing: "auto",
      remote: { externalWebAccess: true, searchContextSize: "medium" },
      local: { engine: "duckduckgo", auth: { type: "none" } },
    },
    features: {
      allowProjectConnectionOverride: true,
    },
    updatedAt: "2026-05-13T00:00:00.000Z",
    updatedBy: "tester",
    ...overrides,
  } as unknown as GlobalConfig;
}

function createProjectConfig(
  overrides?: Partial<ProjectConfig>,
): ProjectConfig {
  return {
    projectId: "project-alpha",
    version: 1,
    updatedAt: "2026-05-13T00:00:00.000Z",
    updatedBy: "tester",
    ...overrides,
  };
}

describe("resolveLlmSelection", () => {
  it("resolves supplier request limits separately from model output capabilities", () => {
    const config = createGlobalConfig();
    config.providerConnections.openai.extra!.maxOutputTokens = 65_536;
    const resolve = () => resolveLlmSelection({ catalog, globalConfig: config, purpose: "agent", modelOverride: "openai/gpt-4o-mini" });
    expect(resolve().config.maxOutputTokens).toBe(65_536);
    delete config.providerConnections.openai.extra!.maxOutputTokens;
    expect(resolve().config.maxOutputTokens).toBeUndefined();
    config.providerConnections.openai.extra!.maxOutputTokens = -1;
    expect(resolve().config.maxOutputTokens).toBeUndefined();
  });
  it("keeps catalog limits when saved model metadata omits them", () => {
    const globalConfig = createGlobalConfig();
    const enriched = structuredClone(catalog);
    enriched.providers[0].models[0] = { ...enriched.providers[0].models[0], maxTokens: 65_536, inputLimit: 120_000, contextLimit: 200_000 };
    const result = resolveLlmSelection({ catalog: enriched, globalConfig, purpose: "analyze", modelOverride: "openai/gpt-4o-mini" });
    expect(result.modelDef).toMatchObject({ maxTokens: 65_536, inputLimit: 120_000, contextLimit: 200_000 });
    globalConfig.providers.find(provider => provider.id === "openai")!.models[0].maxTokens = 32_768;
    expect(resolveLlmSelection({ catalog: enriched, globalConfig, purpose: "analyze", modelOverride: "openai/gpt-4o-mini" }).modelDef.maxTokens).toBe(32_768);
  });

  it("fills current model limits for custom gateways with no matching provider catalog", () => {
    const globalConfig = createGlobalConfig();
    const id = "custom-api:gateway";
    globalConfig.providers.push({ id, label: "Gateway", status: "live", kind: "api", caps: { canFollowUp: true, canCancel: true },
      models: [{ id: "deepseek-v4-flash", label: "DeepSeek" }] });
    globalConfig.providerConnections[id] = { providerId: id, baseUrl: "https://gateway.example/v1", extra: { apiFormat: "openai-responses" } };
    const result = resolveLlmSelection({ catalog, globalConfig, purpose: "analyze", modelOverride: `${id}/deepseek-v4-flash` });
    expect(result.modelDef).toMatchObject({ contextLimit: 1_000_000, maxTokens: 393_216, reasoning: true });
  });

  it("preserves the Jev protocol for a configured connection", () => {
    expect(
      resolveProviderApiFormat({
        providerId: "custom-api:openrouter",
        apiFormat: "jev",
        modelId: "jev-1.13",
      }),
    ).toBe("jev");
  });

  it("surfaces the connection's reasoning efforts on the runtime model", () => {
    const globalConfig = createGlobalConfig();
    const id = "custom-api:gateway";
    globalConfig.providers.push({
      id,
      label: "Gateway",
      status: "live",
      kind: "api",
      caps: { canFollowUp: true, canCancel: true },
      models: [{ id: "deepseek-flash", label: "DeepSeek" }],
    });
    globalConfig.providerConnections[id] = {
      providerId: id,
      baseUrl: "https://gateway.example/v1",
      extra: {
        apiFormat: "openai-responses",
        reasoningEfforts: ["none", "low", "bogus"],
      },
    };
    const result = resolveLlmSelection({
      catalog,
      globalConfig,
      purpose: "commit-message",
      modelOverride: `${id}/deepseek-flash`,
    });
    expect(result.config.supportedReasoningEfforts).toEqual(["none", "low"]);
  });

  it("carries the beta-suppression capability of a strict Anthropic-compatible connection", () => {
    const globalConfig = createGlobalConfig();
    const id = "custom-api:strict-anthropic";
    globalConfig.providers.push({
      id,
      label: "Strict gateway",
      status: "live",
      kind: "api",
      caps: { canFollowUp: true, canCancel: true },
      models: [{ id: "claude-opus-5-5", label: "claude-opus-5-5" }],
    });
    globalConfig.providerConnections[id] = {
      providerId: id,
      baseUrl: "https://gateway.example",
      extra: {
        apiFormat: "anthropic",
        model: "claude-opus-5-5",
        suppressBetaHeaders: true,
        reservedToolPrefixes: ["mcp_", " "],
      },
    };
    const resolve = () =>
      resolveLlmSelection({ catalog, globalConfig, purpose: "agent", modelOverride: `${id}/claude-opus-5-5` });

    expect(resolve().config.suppressBetaHeaders).toBe(true);
    expect(resolve().config.reservedToolPrefixes).toEqual(["mcp_"]);

    globalConfig.providerConnections[id].extra!.suppressBetaHeaders = "true";
    expect(resolve().config.suppressBetaHeaders).toBeUndefined();

    delete globalConfig.providerConnections[id].extra!.suppressBetaHeaders;
    expect(resolve().config.suppressBetaHeaders).toBeUndefined();
  });

  it("keeps an explicitly selected Kiro model on Kiro while OpenAI remains the default", () => {
    const current = createGlobalConfig();
    const providerId = "custom-api:kiro-local";
    const globalConfig = {
      ...current,
      providers: [
        ...current.providers,
        {
          id: providerId,
          label: "Kiro",
          status: "live" as const,
          kind: "api" as const,
          caps: { canFollowUp: true, canCancel: true },
          models: [{ id: "claude-opus-5", label: "Opus 5", isDefault: true }],
        },
      ],
      providerConnections: {
        ...current.providerConnections,
        [providerId]: {
          providerId,
          baseUrl: "http://127.0.0.1:3000/claude-kiro-oauth/v1",
          extra: { kind: "api", apiFormat: "openai", model: "claude-opus-5" },
        },
      },
    };
    const result = resolveLlmSelection({
      catalog,
      globalConfig,
      purpose: "analyze",
      modelOverride: `${providerId}/claude-opus-5`,
    });
    expect(result).toMatchObject({
      providerId,
      modelId: "claude-opus-5",
      config: { baseUrl: "http://127.0.0.1:3000/claude-kiro-oauth/v1" },
    });
    for (const modelOverride of [
      "claude-opus-5",
      `${providerId}/missing`,
      "missing-provider/claude-opus-5",
    ]) {
      expect(() =>
        resolveLlmSelection({
          catalog,
          globalConfig,
          purpose: "analyze",
          modelOverride,
        }),
      ).toThrow("Requested LLM model");
    }
  });

  it("rejects an explicit blocked model instead of selecting the allowed default", () => {
    const globalConfig = createGlobalConfig();
    globalConfig.providerConnections.openai.extra = {
      model: "gpt-4o-mini",
      whitelist: ["gpt-4o-mini"],
    };
    expect(() =>
      resolveLlmSelection({
        catalog,
        globalConfig,
        purpose: "analyze",
        modelOverride: "openai/gpt-4o",
      }),
    ).toThrow("Requested LLM model");
  });

  it("resolves a configured custom API provider even when it is absent from the runtime catalog", () => {
    const current = createGlobalConfig();
    const providerId = "custom-api:rightcodes";
    const result = resolveLlmSelection({
      catalog,
      globalConfig: {
        ...current,
        providers: [
          ...current.providers,
          {
            id: providerId,
            label: "RightCodes",
            status: "live",
            kind: "api",
            caps: { canFollowUp: true, canCancel: true },
            models: [
              { id: "gpt-5.4-mini", label: "gpt-5.4-mini", isDefault: true },
            ],
          },
        ],
        defaultApiProviderId: providerId,
        providerConnections: {
          ...current.providerConnections,
          [providerId]: {
            providerId,
            baseUrl: "https://api.example.com/v1",
            extra: {
              kind: "api",
              apiFormat: "openai",
              model: "gpt-5.4-mini",
            },
          },
        },
      },
      purpose: "analyze",
    });

    expect(result.providerId).toBe(providerId);
    expect(result.modelId).toBe("gpt-5.4-mini");
    expect(result.apiFormat).toBe("openai");
    expect(result.provider.npm).toBe("@ai-sdk/openai-compatible");
  });

  it("routes OpenAI Responses connections to the native OpenAI SDK", () => {
    const providerId = "custom-api:codex-gateway";
    const result = resolveLlmSelection({
      catalog,
      globalConfig: {
        ...createGlobalConfig(),
        providers: [
          {
            id: providerId,
            label: "Codex Gateway",
            status: "live",
            kind: "api",
            caps: { canFollowUp: true, canCancel: true },
            models: [
              { id: "gpt-5.4-codex", label: "gpt-5.4-codex", isDefault: true },
            ],
          },
        ],
        defaultApiProviderId: providerId,
        providerConnections: {
          [providerId]: {
            providerId,
            baseUrl: "https://gateway.example.com/v1",
            extra: {
              kind: "api",
              apiFormat: "openai-responses",
              model: "gpt-5.4-codex",
            },
          },
        },
      },
      purpose: "analyze",
    });

    expect(result.apiFormat).toBe("openai-responses");
    expect(result.provider.npm).toBe("@ai-sdk/openai");
    expect(result.provider.api).toBe("https://gateway.example.com/v1");
    expect(result.config.apiFormat).toBe("openai-responses");
  });

  it("defaults to Chat Completions and switches to Messages for the anthropic protocol", () => {
    const openai = resolveLlmSelection({
      catalog,
      globalConfig: createGlobalConfig(),
      purpose: "analyze",
    });
    expect(openai.providerId).toBe("openai");
    expect(openai.apiFormat).toBe("openai");

    const providerId = "custom-api:claude-gateway";
    const custom = resolveLlmSelection({
      catalog,
      globalConfig: {
        ...createGlobalConfig(),
        providers: [
          {
            id: providerId,
            label: "Claude Gateway",
            status: "live",
            kind: "api",
            caps: { canFollowUp: true, canCancel: true },
            models: [
              {
                id: "claude-sonnet-4-6",
                label: "claude-sonnet-4-6",
                isDefault: true,
              },
            ],
          },
        ],
        defaultApiProviderId: providerId,
        providerConnections: {
          [providerId]: {
            providerId,
            baseUrl: "https://claude-gateway.example.com/v1",
            extra: {
              kind: "api",
              apiFormat: "anthropic",
              model: "claude-sonnet-4-6",
            },
          },
        },
      },
      purpose: "analyze",
    });

    expect(custom.apiFormat).toBe("anthropic");
    expect(custom.provider.npm).toBe("@ai-sdk/anthropic");
    expect(custom.provider.api).toBe("https://claude-gateway.example.com/v1");
  });

  it("prefers project API provider/model override over global default", () => {
    const result = resolveLlmSelection({
      catalog,
      globalConfig: createGlobalConfig(),
      projectConfig: createProjectConfig({
        providerId: "anthropic",
        modelId: "claude-3-5-sonnet-latest",
      }),
      purpose: "analyze",
    });

    expect(result.providerId).toBe("anthropic");
    expect(result.modelId).toBe("claude-3-5-sonnet-latest");
  });

  it("supports plain model override by attaching preferred provider id", () => {
    const result = resolveLlmSelection({
      catalog,
      globalConfig: createGlobalConfig(),
      projectConfig: createProjectConfig({
        providerId: "openai",
      }),
      purpose: "context-signal",
      modelOverride: "gpt-4o-mini",
      useSmallModel: true,
    });

    expect(result.model).toBe("openai/gpt-4o-mini");
  });

  it("names the exact ref a bare model id needs when another provider hosts it", () => {
    const globalConfig = createGlobalConfig();
    globalConfig.providers.push({
      id: "custom-api:beta",
      label: "Beta",
      status: "live",
      kind: "api",
      caps: { canFollowUp: true, canCancel: true },
      models: [{ id: "gpt-6.1-sol", label: "GPT 6.1 Sol" }],
    });
    globalConfig.providerConnections["custom-api:beta"] = {
      providerId: "custom-api:beta",
      baseUrl: "https://beta.example/v1",
      extra: { apiFormat: "openai" },
    };

    expect(() =>
      resolveLlmSelection({
        catalog,
        globalConfig,
        purpose: "context-compaction",
        modelOverride: "gpt-6.1-sol",
      }),
    ).toThrow(/Use custom-api:beta\/gpt-6\.1-sol/);
  });

  it("rejects a bare model id no enabled provider declares", () => {
    expect(() =>
      resolveLlmSelection({
        catalog,
        globalConfig: createGlobalConfig(),
        purpose: "agent",
        modelOverride: "ghost-model",
      }),
    ).toThrow(/not configured on any enabled provider/);
  });

  it("throws when no candidate resolves instead of falling back", () => {
    expect(() =>
      resolveLlmSelection({
        catalog,
        globalConfig: createGlobalConfig({
          defaultApiProviderId: "unsupported",
        }),
        purpose: "analyze",
      }),
    ).toThrow("No LLM provider configured. Please configure one in Settings.");
  });

  it("rejects models blocked by whitelist and falls back to a valid default model", () => {
    const result = resolveLlmSelection({
      catalog,
      globalConfig: createGlobalConfig({
        providerConnections: {
          openai: {
            providerId: "openai",
            baseUrl: "https://api.openai.com/v1",
            extra: {
              kind: "api",
              apiFormat: "openai",
              model: "gpt-4o-mini",
              whitelist: ["gpt-4o-mini"],
            },
          },
          anthropic: {
            providerId: "anthropic",
            baseUrl: "https://api.anthropic.com/v1",
            extra: {
              kind: "api",
              apiFormat: "anthropic",
              model: "claude-3-5-sonnet-latest",
            },
          },
          unsupported: {
            providerId: "unsupported",
            baseUrl: "https://unsupported.example/v1",
            extra: {
              kind: "api",
              apiFormat: "openai",
              model: "default",
            },
          },
        },
      }),
      projectConfig: createProjectConfig({
        providerId: "openai",
        modelId: "gpt-4o",
      }),
      purpose: "analyze",
    });

    expect(result.model).toBe("openai/gpt-4o-mini");
  });

  it("routes DeepSeek Responses models through the reasoning-compatible adapter", () => {
    const base = createGlobalConfig();
    const result = resolveLlmSelection({
      catalog,
      globalConfig: {
        ...base,
        providers: base.providers.map((provider) =>
          provider.id === "openai"
            ? {
                ...provider,
                models: [
                  {
                    id: "deepseek-v4-flash",
                    label: "deepseek-v4-flash",
                    isDefault: true,
                  },
                ],
              }
            : provider,
        ),
        providerConnections: {
          ...base.providerConnections,
          openai: {
            providerId: "openai",
            baseUrl: "https://gateway.example/v1",
            extra: {
              kind: "api",
              apiFormat: "openai-responses",
              model: "deepseek-v4-flash",
            },
          },
        },
      },
      purpose: "agent",
      modelOverride: "openai/deepseek-v4-flash",
    });

    expect(result.provider.npm).toBe("@ai-sdk/open-responses");
    expect(result.apiFormat).toBe("openai-responses");
  });

  it("routes custom DeepSeek API providers to the native DeepSeek SDK", () => {
    const providerId = "custom-api:deepseek";
    const result = resolveLlmSelection({
      catalog,
      globalConfig: {
        ...createGlobalConfig(),
        providers: [
          {
            id: providerId,
            label: "DeepSeek",
            status: "live",
            kind: "api",
            caps: { canFollowUp: true, canCancel: true },
            models: [
              {
                id: "deepseek-v4-flash",
                label: "deepseek-v4-flash",
                isDefault: true,
              },
            ],
          },
        ],
        defaultApiProviderId: providerId,
        providerConnections: {
          [providerId]: {
            providerId,
            baseUrl: "https://api.deepseek.com",
            extra: {
              kind: "api",
              apiFormat: "openai",
              model: "deepseek-v4-flash",
            },
          },
        },
      },
      purpose: "analyze",
    });

    expect(result.provider.npm).toBe("@ai-sdk/deepseek");
    expect(result.modelDef.reasoning).toBe(true);
  });
});

describe("mergeProviderConfig base URL", () => {
  it("fills the version segment the wire will not add", () => {
    const config = mergeProviderConfig("custom-api:gateway", {
      providerId: "custom-api:gateway",
      baseUrl: "https://gateway.example",
      extra: { apiFormat: "openai-responses" },
    });
    expect(config.baseUrl).toBe("https://gateway.example/v1");
  });

  it("keeps a versioned base URL and jev endpoints untouched", () => {
    expect(
      mergeProviderConfig("custom-api:gateway", {
        providerId: "custom-api:gateway",
        baseUrl: "https://gateway.example/v1/",
        extra: { apiFormat: "openai" },
      }).baseUrl,
    ).toBe("https://gateway.example/v1");
    expect(
      mergeProviderConfig("custom-api:typesafe", {
        providerId: "custom-api:typesafe",
        baseUrl: "https://typesafe.example/api",
        extra: { apiFormat: "jev" },
      }).baseUrl,
    ).toBe("https://typesafe.example/api");
  });

  it("normalizes the project override after it wins the merge", () => {
    const config = mergeProviderConfig(
      "custom-api:gateway",
      {
        providerId: "custom-api:gateway",
        baseUrl: "https://gateway.example/v1",
        extra: { apiFormat: "openai" },
      },
      { providerId: "custom-api:gateway", baseUrl: "https://project.example" },
    );
    expect(config.baseUrl).toBe("https://project.example/v1");
  });
});
