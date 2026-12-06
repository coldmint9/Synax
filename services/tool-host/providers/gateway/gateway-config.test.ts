import { describe, expect, it } from "vitest";
import { DEFAULT_GATEWAY_TIMEOUT_MS } from "./gateway-provider.js";
import {
  GATEWAY_TIMEOUT_MS_ENV,
  GATEWAY_TOKEN_ENV,
  GATEWAY_TOOLS_ENV,
  GATEWAY_URL_ENV,
  createGatewayProviderFromEnv,
  gatewayCallbackUrlFromEnv,
  gatewayProviderOptionsFromEnv,
  gatewayToolAllowlistFromEnv,
  parseGatewayTools,
} from "./gateway-config.js";

function envWith(values: Record<string, string>): NodeJS.ProcessEnv {
  return { ...values };
}

describe("parseGatewayTools", () => {
  it("accepts names and definition objects", () => {
    expect(
      parseGatewayTools(
        JSON.stringify([
          " memory.save ",
          {
            name: "kanban.query",
            description: "Query the kanban",
            inputSchema: { type: "object" },
            mutability: "read",
            category: "kanban",
          },
        ]),
      ),
    ).toEqual([
      { name: "memory.save", modelName: "memory_save" },
      {
        name: "kanban.query",
        modelName: "kanban_query",
        description: "Query the kanban",
        inputSchema: { type: "object" },
        mutability: "read",
        category: "kanban",
      },
    ]);
  });

  it("accepts only the engine-derived model-safe name and rejects an empty one", () => {
    expect(
      parseGatewayTools(
        JSON.stringify([
          { name: "git.pr.read", modelName: "git_pr_read" },
        ]),
      ),
    ).toEqual([{ name: "git.pr.read", modelName: "git_pr_read" }]);
    
    expect(() =>
      parseGatewayTools(
        JSON.stringify([{ name: "git.pr.read", modelName: "git_pr_read_v2" }]),
      ),
    ).toThrow(/modelName must be git_pr_read/);
    expect(() =>
      parseGatewayTools(JSON.stringify([{ name: "x", modelName: " " }])),
    ).toThrow(/modelName must be a non-empty string/);
  });

  it("rejects a model-safe name that collides with another entry", () => {
    expect(() =>
      parseGatewayTools(JSON.stringify(["memory.save", "memory_save"])),
    ).toThrow(/lists memory_save more than once/);
  });

  it("rejects malformed JSON, non-arrays and duplicate names", () => {
    expect(() => parseGatewayTools("{")).toThrow(
      `${GATEWAY_TOOLS_ENV} must be valid JSON`,
    );
    expect(() => parseGatewayTools(JSON.stringify({ name: "x" }))).toThrow(
      `${GATEWAY_TOOLS_ENV} must be a JSON array`,
    );
    expect(() =>
      parseGatewayTools(JSON.stringify(["memory.save", "memory.save"])),
    ).toThrow(/lists memory.save more than once/);
  });

  it("rejects entries without a name and unknown mutability", () => {
    expect(() => parseGatewayTools(JSON.stringify([""]))).toThrow(
      /non-empty tool name/,
    );
    expect(() => parseGatewayTools(JSON.stringify([{ description: "x" }]))).toThrow(
      /name must be a non-empty string/,
    );
    expect(() =>
      parseGatewayTools(JSON.stringify([{ name: "x", mutability: "delete" }])),
    ).toThrow(/mutability must be read, write or task/);
    expect(() =>
      parseGatewayTools(JSON.stringify([{ name: "x", inputSchema: [] }])),
    ).toThrow(/inputSchema must be an object/);
  });
});

describe("gatewayProviderOptionsFromEnv", () => {
  it("returns undefined when the gateway is not configured and still scrubs the token", () => {
    const env = envWith({ [GATEWAY_TOKEN_ENV]: "secret-token" });

    expect(gatewayProviderOptionsFromEnv(env)).toBeUndefined();
    expect(env[GATEWAY_TOKEN_ENV]).toBeUndefined();
  });

  it("scrubs the token when validation fails, so a disabled gateway cannot leak it", () => {
    const env = envWith({
      [GATEWAY_URL_ENV]: "http://127.0.0.1:9",
      [GATEWAY_TOKEN_ENV]: "secret-token",
    });

    expect(() => gatewayProviderOptionsFromEnv(env)).toThrow(
      `${GATEWAY_TOOLS_ENV} is required`,
    );
    expect(env[GATEWAY_TOKEN_ENV]).toBeUndefined();
  });

  it("requires the URL, allowlist and token together", () => {
    expect(() =>
      gatewayProviderOptionsFromEnv(
        envWith({ [GATEWAY_TOOLS_ENV]: JSON.stringify(["memory.save"]) }),
      ),
    ).toThrow(`${GATEWAY_URL_ENV} is required`);
    expect(() =>
      gatewayProviderOptionsFromEnv(
        envWith({ [GATEWAY_URL_ENV]: "http://127.0.0.1:9" }),
      ),
    ).toThrow(`${GATEWAY_TOOLS_ENV} is required`);
    expect(() =>
      gatewayProviderOptionsFromEnv(
        envWith({
          [GATEWAY_URL_ENV]: "http://127.0.0.1:9",
          [GATEWAY_TOOLS_ENV]: JSON.stringify(["memory.save"]),
        }),
      ),
    ).toThrow(`${GATEWAY_TOKEN_ENV} must be set`);
  });

  it("reads the options once and scrubs the token from the environment", () => {
    const env = envWith({
      [GATEWAY_URL_ENV]: "http://127.0.0.1:9",
      [GATEWAY_TOKEN_ENV]: "secret-token",
      [GATEWAY_TOOLS_ENV]: JSON.stringify([
        { name: "kanban.query", mutability: "read" },
      ]),
    });

    expect(gatewayProviderOptionsFromEnv(env)).toEqual({
      baseUrl: "http://127.0.0.1:9",
      token: "secret-token",
      tools: [{ name: "kanban.query", modelName: "kanban_query", mutability: "read" }],
      timeoutMs: DEFAULT_GATEWAY_TIMEOUT_MS,
    });
    expect(env[GATEWAY_TOKEN_ENV]).toBeUndefined();
  });

  it("reads a configurable timeout and rejects invalid values", () => {
    const base = {
      [GATEWAY_URL_ENV]: "http://127.0.0.1:9",
      [GATEWAY_TOKEN_ENV]: "secret-token",
      [GATEWAY_TOOLS_ENV]: JSON.stringify(["memory.save"]),
    };
    expect(
      gatewayProviderOptionsFromEnv(
        envWith({ ...base, [GATEWAY_TIMEOUT_MS_ENV]: "5000" }),
      )?.timeoutMs,
    ).toBe(5_000);
    for (const invalid of ["0", "-1", "abc", "1.5"]) {
      expect(() =>
        gatewayProviderOptionsFromEnv(
          envWith({ ...base, [GATEWAY_TIMEOUT_MS_ENV]: invalid }),
        ),
      ).toThrow(`${GATEWAY_TIMEOUT_MS_ENV} must be a positive integer`);
    }
  });

  it("treats an empty allowlist as disabled and scrubs the token", () => {
    const env = envWith({
      [GATEWAY_URL_ENV]: "http://127.0.0.1:9",
      [GATEWAY_TOKEN_ENV]: "secret-token",
      [GATEWAY_TOOLS_ENV]: "[]",
    });

    expect(gatewayProviderOptionsFromEnv(env)).toBeUndefined();
    expect(env[GATEWAY_TOKEN_ENV]).toBeUndefined();
  });

  it("builds a provider from the environment", () => {
    const env = envWith({
      [GATEWAY_URL_ENV]: "http://127.0.0.1:9",
      [GATEWAY_TOKEN_ENV]: "secret-token",
      [GATEWAY_TOOLS_ENV]: JSON.stringify(["memory.save"]),
    });
    const provider = createGatewayProviderFromEnv(env);
    expect(provider?.name).toBe("gateway");
    expect(provider?.tools().map((entry) => entry.name)).toEqual([
      "memory.save",
      "memory_save",
    ]);
    expect(
      createGatewayProviderFromEnv(envWith({})),
    ).toBeUndefined();
  });
});

describe("gateway callback contract", () => {
  it("reads the allowlist names without consuming the token", () => {
    const env = envWith({
      [GATEWAY_TOKEN_ENV]: "secret-token",
      [GATEWAY_TOOLS_ENV]: JSON.stringify([
        "session.list",
        { name: "computer.use", mutability: "task" },
      ]),
    });

    expect(gatewayToolAllowlistFromEnv(env)).toEqual([
      "session.list",
      "computer.use",
    ]);
    expect(env[GATEWAY_TOKEN_ENV]).toBe("secret-token");
  });

  it("distinguishes an unset allowlist from an empty or malformed one", () => {
    expect(gatewayToolAllowlistFromEnv(envWith({}))).toBeUndefined();
    expect(
      gatewayToolAllowlistFromEnv(envWith({ [GATEWAY_TOOLS_ENV]: "[]" })),
    ).toEqual([]);
    expect(
      gatewayToolAllowlistFromEnv(envWith({ [GATEWAY_TOOLS_ENV]: "{" })),
    ).toEqual([]);
    expect(
      gatewayToolAllowlistFromEnv(
        envWith({
          [GATEWAY_TOOLS_ENV]: JSON.stringify([
            { name: "session.list", modelName: "session_list_v2" },
          ]),
        }),
      ),
    ).toEqual([]);
  });

  it("reads the callback origin without requiring the rest of the setup", () => {
    expect(gatewayCallbackUrlFromEnv(envWith({}))).toBe("");
    expect(
      gatewayCallbackUrlFromEnv(
        envWith({ [GATEWAY_URL_ENV]: " http://127.0.0.1:9 " }),
      ),
    ).toBe("http://127.0.0.1:9");
  });
});
