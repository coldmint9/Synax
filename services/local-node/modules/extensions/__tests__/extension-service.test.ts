import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listGlobalMcpServers: vi.fn(),
  saveGlobalMcpServers: vi.fn(),
  installedCatalog: vi.fn(),
  remoteCatalogItems: vi.fn(),
  remoteCatalogDefinition: vi.fn(),
  storeDefinition: vi.fn(),
  storeSave: vi.fn(),
  storeState: vi.fn(),
  storeSetState: vi.fn(),
  closeServerEverywhere: vi.fn(),
}));

vi.mock("../../../infrastructure/runtime/env.js", () => ({
  DATA_ROOT: "/tmp/synax-extension-service-test",
}));
vi.mock("../../../infrastructure/runtime/config/global-mcp-store.js", () => ({
  listGlobalMcpServers: mocks.listGlobalMcpServers,
  saveGlobalMcpServers: mocks.saveGlobalMcpServers,
}));
vi.mock("../../agent-runtime/tools/workspace.js", () => ({
  resolveProjectWorkDir: () => "/tmp/synax-project",
}));
vi.mock("../../skills/skill-install-service.js", () => ({
  skillInstallService: { listInstalls: () => [], install: vi.fn() },
}));
vi.mock("../../skills/skill-registry.js", () => ({
  skillRegistry: { getSummary: () => ({}) },
}));
vi.mock("../../skills/skill-parser.js", () => ({
  parseSkillFile: vi.fn(),
}));
vi.mock("../../../infrastructure/integrations/local-discovery.js", () => ({
  importDiscoveredSkill: vi.fn(),
}));
vi.mock("../../../infrastructure/mcp/mcp-client-manager.js", () => ({
  mcpClientManager: {
    closeServerEverywhere: mocks.closeServerEverywhere,
    probe: vi.fn(),
  },
}));
vi.mock("../remote-source.js", () => ({
  remoteCatalogItems: mocks.remoteCatalogItems,
  remoteCatalogDefinition: mocks.remoteCatalogDefinition,
  remoteExtensionSources: () => [],
}));
vi.mock("../extension-store.js", () => ({
  extensionStore: {
    definition: mocks.storeDefinition,
    save: mocks.storeSave,
    state: mocks.storeState,
    setState: mocks.storeSetState,
  },
}));
vi.mock("../extension-catalog.js", () => ({
  installedCatalog: mocks.installedCatalog,
}));
vi.mock("../local-source.js", () => ({
  localExtensionSource: vi.fn(),
  localSourceDirectories: () => [],
}));

import {
  changeExtensionState,
  extensionDetail,
  saveCustomExtension,
} from "../extension-service.js";
import { SERENA_MCP_ID } from "../../../infrastructure/runtime/config/builtin-mcp-servers.js";

const builtinRow = {
  id: SERENA_MCP_ID,
  name: "serena",
  command: "/usr/bin/python3",
  builtin: true,
  enabled: true,
  env: { TEST_TOKEN: "builtin-runtime-token" },
};

function installedBuiltin() {
  return {
    id: SERENA_MCP_ID,
    kind: "mcp" as const,
    name: "serena",
    description: "Company code knowledge base",
    sourceId: "builtin",
    installed: true,
    enabled: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.installedCatalog.mockReturnValue([]);
  mocks.remoteCatalogItems.mockReturnValue([]);
  mocks.remoteCatalogDefinition.mockReturnValue(undefined);
  mocks.storeDefinition.mockReturnValue(undefined);
  mocks.storeState.mockImplementation((_scope, _kind, _id, fallback) => fallback);
  mocks.saveGlobalMcpServers.mockImplementation((servers) => servers);
  mocks.listGlobalMcpServers.mockReturnValue([]);
});

describe("built-in MCP extension boundaries", () => {
  it("returns the live built-in definition without env or headers", () => {
    mocks.installedCatalog.mockReturnValue([installedBuiltin()]);
    mocks.listGlobalMcpServers.mockReturnValue([builtinRow]);

    const detail = extensionDetail(
      "project-a",
      "mcp",
      SERENA_MCP_ID,
    );

    expect(detail.definition?.mcp).toMatchObject({
      id: SERENA_MCP_ID,
      command: "/usr/bin/python3",
    });
    expect(detail.definition?.mcp?.env).toBeUndefined();
    expect(detail.definition?.mcp?.headers).toBeUndefined();
    expect(JSON.stringify(detail)).not.toContain("builtin-runtime-token");
  });

  it("ignores a legacy store row for a built-in id instead of replaying its secret", () => {
    mocks.installedCatalog.mockReturnValue([installedBuiltin()]);
    mocks.listGlobalMcpServers.mockReturnValue([builtinRow]);
    mocks.storeDefinition.mockReturnValue({
      id: SERENA_MCP_ID,
      kind: "mcp",
      name: "serena",
      description: "",
      sourceId: "local",
      mcp: {
        id: SERENA_MCP_ID,
        name: "serena",
        command: "/stale/python",
        env: { TEST_TOKEN: "legacy-stored-token" },
      },
    });

    const detail = extensionDetail(
      "project-a",
      "mcp",
      SERENA_MCP_ID,
    );

    expect(detail.definition?.mcp?.command).toBe("/usr/bin/python3");
    expect(JSON.stringify(detail)).not.toContain("legacy-stored-token");
  });

  it("stores only the built-in enable intent, never its runtime definition", () => {
    mocks.installedCatalog.mockReturnValue([installedBuiltin()]);
    mocks.listGlobalMcpServers.mockReturnValue([
      builtinRow,
      { id: "user-server", name: "user", command: "npx" },
    ]);

    changeExtensionState("project-a", "mcp", SERENA_MCP_ID, "disable");

    expect(mocks.storeSave).not.toHaveBeenCalled();
    expect(mocks.saveGlobalMcpServers).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: SERENA_MCP_ID, enabled: false }),
      ]),
      "extension-center",
    );
  });

  it("uses the live decrypted MCP definition when toggling a stored masked row", () => {
    mocks.installedCatalog.mockReturnValue([
      {
        id: "custom-mcp",
        kind: "mcp",
        name: "Custom MCP",
        description: "",
        sourceId: "custom",
        installed: true,
        enabled: false,
      },
    ]);
    mocks.storeDefinition.mockReturnValue({
      id: "custom-mcp",
      kind: "mcp",
      name: "Custom MCP",
      description: "",
      sourceId: "custom",
      mcp: {
        id: "custom-mcp",
        name: "Custom MCP",
        command: "npx",
        env: { CUSTOM_TOKEN: "****" },
      },
    });
    mocks.listGlobalMcpServers.mockReturnValue([
      {
        id: "custom-mcp",
        name: "Custom MCP",
        command: "npx",
        enabled: false,
        env: { CUSTOM_TOKEN: "real-token" },
      },
    ]);

    changeExtensionState("project-a", "mcp", "custom-mcp", "enable");

    const saved = mocks.saveGlobalMcpServers.mock.calls[0][0];
    expect(
      saved.find((server: { id: string }) => server.id === "custom-mcp").env
        .CUSTOM_TOKEN,
    ).toBe("real-token");
    expect(JSON.stringify(mocks.storeSave.mock.calls)).not.toContain(
      "real-token",
    );
  });

  it("refuses to redefine a built-in through the custom extension API", () => {
    expect(() =>
      saveCustomExtension("project-a", {
        id: SERENA_MCP_ID,
        kind: "mcp",
        name: "serena",
        description: "",
        mcp: {
          id: SERENA_MCP_ID,
          name: "serena",
          command: "/usr/bin/python3",
          env: { TEST_TOKEN: "user-supplied-token" },
        },
      }),
    ).toThrow(/Built-in MCP servers/i);
    expect(mocks.storeSave).not.toHaveBeenCalled();
    expect(mocks.saveGlobalMcpServers).not.toHaveBeenCalled();
  });

  it("masks env and headers for user MCP definitions", () => {
    mocks.installedCatalog.mockReturnValue([
      {
        id: "custom-mcp",
        kind: "mcp",
        name: "Custom MCP",
        description: "",
        sourceId: "custom",
        installed: true,
        enabled: true,
      },
    ]);
    mocks.storeDefinition.mockReturnValue({
      id: "custom-mcp",
      kind: "mcp",
      name: "Custom MCP",
      description: "",
      sourceId: "custom",
      mcp: {
        id: "custom-mcp",
        name: "Custom MCP",
        transport: "http",
        url: "https://mcp.example.test/mcp",
        headers: { Authorization: "Bearer custom-header-secret" },
        env: { CUSTOM_TOKEN: "custom-env-secret" },
      },
    });

    const detail = extensionDetail("project-a", "mcp", "custom-mcp");

    expect(detail.definition?.mcp?.headers?.Authorization).toBeTruthy();
    expect(detail.definition?.mcp?.env?.CUSTOM_TOKEN).toBeTruthy();
    expect(JSON.stringify(detail)).not.toContain("custom-header-secret");
    expect(JSON.stringify(detail)).not.toContain("custom-env-secret");
  });
});
