import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  local: vi.fn(),
  remote: vi.fn(),
  servers: vi.fn(),
  skills: vi.fn(),
}));
vi.mock("../local-source.js", () => ({ localExtensionSource: mocks.local }));
vi.mock("../remote-source.js", () => ({
  remoteCatalogItems: mocks.remote,
  remoteExtensionSources: () => [],
}));
vi.mock("../../agent-runtime/tool-registry.js", () => ({
  toolRegistry: { list: () => [] },
}));
vi.mock("../../skills/skill-registry.js", () => ({
  skillRegistry: { listSummaries: (...args: unknown[]) => mocks.skills(...args) },
}));
vi.mock("../../skills/skill-source-service.js", () => ({
  skillSourceService: { listSources: () => [] },
}));
vi.mock(
  "../../../infrastructure/runtime/config/global-mcp-store.js",
  () => ({ listGlobalMcpServers: mocks.servers }),
);
vi.mock("../extension-store.js", () => ({
  extensionStore: {
    definitions: () => [],
    state: (_project: string, _kind: string, _id: string, state: unknown) =>
      state,
  },
}));
import { listExtensions } from "../extension-catalog.js";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.remote.mockReturnValue([]);
  mocks.servers.mockReturnValue([]);
  mocks.skills.mockReturnValue([]);
  mocks.local.mockReturnValue({
    tools: [],
    skills: [],
    warnings: ["Tool manifest is invalid"],
    locations: [
      {
        kind: "skill",
        status: "error",
        path: "/skills",
        message: "Skill directory unavailable",
      },
      {
        kind: "mcp",
        status: "error",
        path: "/mcp",
        message: "MCP configuration invalid",
      },
    ],
    mcp: {
      servers: [],
      unsupported: [{ name: "Remote MCP", reason: "Unsupported transport" }],
    },
  });
});

describe("local extension catalog scope", () => {
  it.each([
    ["tool", ["Tool manifest is invalid"]],
    ["skill", ["/skills: Skill directory unavailable"]],
    [
      "mcp",
      ["/mcp: MCP configuration invalid", "Remote MCP: Unsupported transport"],
    ],
  ] as const)("shows only %s discovery warnings", async (kind, warnings) => {
    const result = await listExtensions("project-a", {
      view: "market",
      source: "local",
      kind,
    });
    expect(result.warnings).toEqual(warnings);
    expect(mocks.remote).not.toHaveBeenCalled();
  });
  it("keeps all discovery warnings for legacy mixed catalogs", async () => {
    const result = await listExtensions("project-a", {
      view: "market",
      source: "local",
    });
    expect(result.warnings).toHaveLength(4);
  });
  it("does not scan local files for installed and built-in views", async () => {
    await listExtensions("project-a", { view: "installed", kind: "tool" });
    await listExtensions("project-a", {
      view: "market",
      source: "builtin",
      kind: "tool",
    });
    expect(mocks.local).not.toHaveBeenCalled();
    expect(mocks.remote).not.toHaveBeenCalled();
  });

  it("lists built-in MCP servers without their runtime credentials", async () => {
    mocks.servers.mockReturnValue([
      {
        id: "builtin-serena",
        name: "serena",
        command: "/usr/bin/python3",
        builtin: true,
        enabled: true,
        env: { TEST_TOKEN: "listing-builtin-token" },
        headers: { Authorization: "Bearer listing-builtin-header" },
      },
    ]);

    const result = await listExtensions("project-a", {
      view: "installed",
      kind: "mcp",
    });

    expect(JSON.stringify(result)).not.toContain("listing-builtin-token");
    expect(JSON.stringify(result)).not.toContain("listing-builtin-header");
    expect(
      result.items.find((item) => item.id === "builtin-serena"),
    ).toMatchObject({ sourceId: "builtin", installed: true, enabled: true });
  });
});


function skillSummary(name: string, extras: Record<string, unknown> = {}) {
  return {
    id: `project/${name}`,
    name,
    label: name,
    description: `说明：${name}`,
    sourceId: "project",
    sourceKind: "project",
    version: "1",
    appliesTo: [],
    requiredCapabilities: [],
    permissionHints: [],
    status: "available",
    installPath: `/tmp/.synax/skills/${name}/SKILL.md`,
    installed: true,
    ...extras,
  };
}

describe("generated skill catalog", () => {
  it("puts self-generated project skills in their own source and leaves ordinary and hand-written ones alone", async () => {
    mocks.skills.mockReturnValue([
      skillSummary("auto-rg-bash-abc123"),
      skillSummary("learned-scope-creep-1a2b3c"),
      skillSummary("personal-mode-f00d12"),
      skillSummary("shared-shared-aa11"),
      skillSummary("my-review-checklist"),
      skillSummary("builtin-helper", { sourceId: "builtin", sourceKind: "builtin", id: "builtin/builtin-helper" }),
    ]);

    const generated = await listExtensions("project-a", {
      view: "market",
      source: "generated",
      kind: "skill",
    });
    expect(generated.items.map((item) => item.name).sort()).toEqual([
      "auto-rg-bash-abc123",
      "learned-scope-creep-1a2b3c",
      "personal-mode-f00d12",
    ]);
    expect(generated.items.every((item) => item.sourceId === "generated")).toBe(true);

    const installed = await listExtensions("project-a", {
      view: "installed",
      kind: "skill",
    });
    expect(installed.items.map((item) => item.name).sort()).toEqual([
      "builtin-helper",
      "my-review-checklist",
      "shared-shared-aa11",
    ]);

    const local = await listExtensions("project-a", {
      view: "market",
      source: "local",
      kind: "skill",
    });
    expect(local.items.map((item) => item.name).sort()).toEqual([
      "my-review-checklist",
      "shared-shared-aa11",
    ]);
  });
});
