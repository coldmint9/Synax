import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDefaultUserGlobalConfig } from "../config/config-defaults.js";
import {
  GLOBAL_CONFIG_FILE,
  MEMORY_CONFIG_FILE,
  TEMPLATE_CONFIG_FILE,
  carryConfigState,
  isCarriedConfig,
  mergeConfigFile,
  repairProviderConfig,
} from "./config-state.js";

let base: string;
let roots: { from: string; to: string };

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), "synax-config-carry-"));
  roots = { from: path.join(base, "v2"), to: path.join(base, "v3") };
  await mkdir(roots.from, { recursive: true });
  await mkdir(roots.to, { recursive: true });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function write(at: "from" | "to", relative: string, value: unknown): Promise<void> {
  const target = path.join(roots[at], relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(value), "utf8");
}

async function read(at: "from" | "to", relative: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(roots[at], relative), "utf8")) as Record<
    string,
    unknown
  >;
}

it("only claims the files the config store owns", () => {
  expect(isCarriedConfig(GLOBAL_CONFIG_FILE)).toBe(true);
  expect(isCarriedConfig(TEMPLATE_CONFIG_FILE)).toBe(true);
  expect(isCarriedConfig(MEMORY_CONFIG_FILE)).toBe(true);
  expect(isCarriedConfig("config/projects/ws_a.json")).toBe(false);
  expect(isCarriedConfig("config/global-config.json.bak")).toBe(false);
  expect(isCarriedConfig("project-settings/ws_a.json")).toBe(false);
});

it("takes the whole v2 file on a first launch instead of merging into defaults", async () => {
  await write("from", GLOBAL_CONFIG_FILE, {
    providers: [{ id: "custom-api:v2" }],
    defaultApiProviderId: "custom-api:v2",
  });
  await write("to", GLOBAL_CONFIG_FILE, { providers: [], defaultApiProviderId: "openai" });

  const carry = await carryConfigState(roots, { replaceExisting: true });

  expect(carry.carried).toContain(GLOBAL_CONFIG_FILE);
  expect(await read("to", GLOBAL_CONFIG_FILE)).toEqual({
    providers: [{ id: "custom-api:v2" }],
    defaultApiProviderId: "custom-api:v2",
  });
});

it("keeps the v3 provider and adds the v2 one when both roots already ran", async () => {
  await write("from", GLOBAL_CONFIG_FILE, {
    providers: [{ id: "custom-api:v2", models: [{ id: "deepseek" }] }],
    providerConnections: {
      "custom-api:v2": { providerId: "custom-api:v2", apiKey: "enc:v2", baseUrl: "https://v2" },
    },
  });
  await write("to", GLOBAL_CONFIG_FILE, {
    providers: [{ id: "custom-api:v3", models: [] }],
    providerConnections: {
      "custom-api:v3": { providerId: "custom-api:v3", apiKey: "enc:v3", baseUrl: "https://v3" },
    },
    defaultApiProviderId: "custom-api:v3",
  });

  await carryConfigState(roots);

  const merged = (await read("to", GLOBAL_CONFIG_FILE)) as {
    providers: Array<{ id: string }>;
    providerConnections: Record<string, { apiKey: string }>;
    defaultApiProviderId: string;
  };
  expect(merged.providers.map((provider) => provider.id)).toEqual([
    "custom-api:v3",
    "custom-api:v2",
  ]);
  expect(merged.providerConnections["custom-api:v3"].apiKey).toBe("enc:v3");
  expect(merged.providerConnections["custom-api:v2"].apiKey).toBe("enc:v2");
  
  expect(merged.defaultApiProviderId).toBe("custom-api:v3");
});

it("fills the settings v3 left at its defaults and keeps the ones it changed", async () => {
  await write("from", GLOBAL_CONFIG_FILE, {
    mcpServers: [{ id: "mcp-v2", name: "v2" }],
    gitLab: { accounts: [{ host: "gitlab.example.com" }] },
    computerUse: { enabled: true, jev: { enabled: true } },
    superCoding: { maxNodes: 12 },
    inputOptimizationModel: "custom-api:v2/deepseek",
    terminalShellPath: "",
    webSearch: { routing: "auto" },
  });
  await write("to", GLOBAL_CONFIG_FILE, {
    mcpServers: [],
    gitLab: { accounts: [] },
    computerUse: { enabled: false },
    inputOptimizationModel: "",
    terminalShellPath: "/bin/zsh",
    webSearch: { routing: "local" },
  });

  await carryConfigState(roots);

  const merged = (await read("to", GLOBAL_CONFIG_FILE)) as Record<string, unknown> & {
    mcpServers: Array<{ id: string }>;
    gitLab: { accounts: Array<{ host: string }> };
    computerUse: { enabled: boolean; jev?: { enabled: boolean } };
    superCoding?: { maxNodes: number };
    inputOptimizationModel: string;
    terminalShellPath: string;
    webSearch: { routing: string };
  };
  
  expect(merged.mcpServers.map((server) => server.id)).toEqual(["mcp-v2"]);
  expect(merged.gitLab.accounts.map((account) => account.host)).toEqual([
    "gitlab.example.com",
  ]);
  expect(merged.computerUse.jev?.enabled).toBe(true);
  expect(merged.superCoding?.maxNodes).toBe(12);
  expect(merged.inputOptimizationModel).toBe("custom-api:v2/deepseek");
  
  expect(merged.terminalShellPath).toBe("/bin/zsh");
  expect(merged.webSearch.routing).toBe("local");
});

it("copies memory settings only when v3 has none", async () => {
  await write("from", MEMORY_CONFIG_FILE, { budgetTokens: 1200, profilesEnabled: true });

  await carryConfigState(roots);

  expect(await read("to", MEMORY_CONFIG_FILE)).toEqual({
    budgetTokens: 1200,
    profilesEnabled: true,
  });

  await write("to", MEMORY_CONFIG_FILE, { budgetTokens: 900, profilesEnabled: false });
  await carryConfigState(roots);
  
  expect((await read("to", MEMORY_CONFIG_FILE)).budgetTokens).toBe(900);
});

it("keeps a damaged v3 file and reports it instead of merging into it", async () => {
  await write("from", GLOBAL_CONFIG_FILE, { providers: [{ id: "custom-api:v2" }] });
  await mkdir(path.join(roots.to, "config"), { recursive: true });
  await writeFile(path.join(roots.to, GLOBAL_CONFIG_FILE), "{not json", "utf8");

  const carry = await carryConfigState(roots);

  expect(carry.carried).not.toContain(GLOBAL_CONFIG_FILE);
  expect(carry.warnings.join(" ")).toContain("unreadable");
  expect(await readFile(path.join(roots.to, GLOBAL_CONFIG_FILE), "utf8")).toBe("{not json");
});

it("merges keyed lists by identity and replaces unkeyed ones wholesale", () => {
  const defaults = createDefaultUserGlobalConfig();
  const merged = mergeConfigFile(
    {
      providers: [{ id: "custom-api:v2", label: "v2" }],
      mcpServers: [{ id: "mcp-v2", name: "v2" }],
      gitLab: { accounts: [{ host: "b.example.com" }, { host: "a.example.com" }] },
      superCoding: { routes: [{ model: "v2" }] },
    },
    {
      providers: [],
      mcpServers: [{ id: "mcp-v3", name: "v3" }],
      gitLab: { accounts: [{ host: "a.example.com" }] },
      superCoding: { routes: [{ model: "v3" }] },
    },
    defaults,
  ) as {
    providers: Array<{ id: string }>;
    mcpServers: Array<{ id: string }>;
    gitLab: { accounts: Array<{ host: string }> };
    superCoding: { routes: Array<{ model: string }> };
  };

  expect(merged.providers.map((provider) => provider.id)).toEqual(["custom-api:v2"]);
  expect(merged.mcpServers.map((server) => server.id)).toEqual(["mcp-v3", "mcp-v2"]);
  expect(merged.gitLab.accounts.map((account) => account.host)).toEqual([
    "a.example.com",
    "b.example.com",
  ]);
  expect(merged.superCoding.routes).toEqual([{ model: "v3" }]);
});

it("repairs config pointers the migration could not carry", () => {
  const config = {
    providers: [
      {
        id: "custom-api:keep",
        kind: "api",
        status: "live",
        models: [
          { id: "a", label: "A", isDefault: true },
          { id: "b", label: "B" },
        ],
      },
      { id: "custom-api:keep", kind: "api", status: "live", models: [] },
      { kind: "api", models: [] },
      { id: "custom-api:empty", kind: "api", status: "live", models: [] },
      { id: "custom-api:gone", kind: "api", status: "live", models: [] },
    ],
    providerConnections: {
      "custom-api:keep": {
        providerId: "custom-api:keep",
        apiKey: "k",
        extra: { model: "removed-model" },
      },
      "custom-api:empty": {
        providerId: "custom-api:empty",
        apiKey: "k",
        extra: { model: "only-model" },
      },
      "custom-api:gone": { providerId: "custom-api:gone", apiKey: "k" },
    },
    defaultApiProviderId: "custom-api:gone",
  };

  const { config: repaired, repairs } = repairProviderConfig(config);
  const providers = repaired.providers as Array<Record<string, unknown>>;

  expect(providers.map((provider) => provider.id)).toEqual([
    "custom-api:keep",
    "custom-api:empty",
    "custom-api:gone",
  ]);
  const connections = repaired.providerConnections as Record<string, { extra: { model: string } }>;
  expect(connections["custom-api:keep"].extra.model).toBe("a");
  expect(providers[1].models).toEqual([
    { id: "only-model", label: "only-model", capabilities: ["chat"] },
  ]);
  expect(providers[2].status).toBe("inactive");
  expect(repaired.defaultApiProviderId).toBe("custom-api:keep");
  expect(repairs.join("\n")).toContain("defaultApiProviderId: custom-api:gone");
});

it("leaves a config whose pointers all resolve untouched", () => {
  const config = {
    providers: [
      {
        id: "custom-api:live",
        kind: "api",
        status: "live",
        models: [{ id: "model", label: "model", isDefault: true }],
      },
    ],
    providerConnections: {
      "custom-api:live": {
        providerId: "custom-api:live",
        apiKey: "k",
        extra: { model: "model" },
      },
    },
    defaultApiProviderId: "custom-api:live",
  };

  const { repairs } = repairProviderConfig(config);

  expect(repairs).toEqual([]);
});
