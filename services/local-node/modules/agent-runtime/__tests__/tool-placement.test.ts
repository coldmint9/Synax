import { BROWSER_TOOLS, browserToolId } from "../../../../mcp/browser/browser-manifest.js";
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPOSED_TOOL_IDS,
  CONDITIONAL_TOOL_IDS,
  LOCAL_GATEWAY_DEFAULT_TOOL_IDS,
  PROVIDER_TOOL_IDS,
  READ_ONLY_AUTHORITY_TOOL_IDS,
  SIDECAR_NATIVE_TOOL_NAMES,
  TOOL_PLACEMENTS,
  classifyTool,
  engineRouteFor,
  placementFor,
  resolveDeploymentCapabilities,
  resolveReachableTools,
  routeFor,
  type ToolPlacement,
} from "../tool-placement.js";
import { ensureAgentRuntimeToolsRegistered } from "../../../composition/agent-runtime-tools.js";
import { toolRegistry } from "../tool-registry.js";

ensureAgentRuntimeToolsRegistered();

const PLACEMENTS: ReadonlySet<ToolPlacement> = new Set([
  "kernel",
  "host",
  "authority",
  "client",
]);

const envKeys = [
  "SYNAX_DEPLOYMENT",
  "SYNAX_TOOL_HOST_GATEWAY_URL",
  "SYNAX_TOOL_HOST_GATEWAY_TOOLS",
] as const;
const priorEnv = new Map(envKeys.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const [key, value] of priorEnv)
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
});


function sidecarNativeNames(): Set<string> {
  const sources = ["echo.rs", "file.rs", "search.rs"].map((file) =>
    fs.readFileSync(
      new URL(
        `../../../../../runtime-sidecar/src/session/tools/native/${file}`,
        import.meta.url,
      ),
      "utf8",
    ),
  );
  return new Set(
    sources.flatMap((source) =>
      [...source.matchAll(/NativeTool::(?:new|writing)\(\s*"([^"]+)"/g)].map(
        (match) => match[1],
      ),
    ),
  );
}

describe("tool placement table", () => {
  it("classifies every registered tool from the table", () => {
    const registered = toolRegistry.list().map((tool) => tool.id);
    const unclassified = registered.filter(
      (id) => classifyTool(id).source !== "registry",
    );
    expect(unclassified).toEqual([]);
  });

  it("keeps no entry for a tool that is not registered", () => {
    const registered = new Set(toolRegistry.list().map((tool) => tool.id));
    const stale = Object.keys(TOOL_PLACEMENTS).filter(
      (id) =>
        !registered.has(id) &&
        !CONDITIONAL_TOOL_IDS.has(id) &&
        !PROVIDER_TOOL_IDS.has(id) &&
        !COMPOSED_TOOL_IDS.has(id),
    );
    expect(stale).toEqual([]);
  });

  it("uses only the known placements and capability tags", () => {
    for (const [id, spec] of Object.entries(TOOL_PLACEMENTS)) {
      expect(PLACEMENTS.has(spec.placement), id).toBe(true);
      for (const capability of spec.capabilities)
        expect(["workspace", "login", "device"], id).toContain(capability);
      expect(routeFor(spec.placement), id).toMatch(
        /^(native|rpc|gateway|excluded)$/,
      );
    }
  });

  it("tags the dependency each placement carries", () => {
    expect(TOOL_PLACEMENTS["git.pr.read"].capabilities).not.toContain("login");
    expect(TOOL_PLACEMENTS["computer.use"].placement).toBe("authority");
    expect(TOOL_PLACEMENTS["computer.use"].capabilities).toContain("device");
    expect(TOOL_PLACEMENTS["file.read"].capabilities).toContain("workspace");
  });

  it("mirrors the read mutability of registered authority tools", () => {
    const registered = toolRegistry
      .list()
      .filter(
        (tool) =>
          placementFor(tool.id) === "authority" && tool.mutability === "read",
      )
      .map((tool) => tool.id);
    
    
    expect([...READ_ONLY_AUTHORITY_TOOL_IDS].sort()).toEqual(
      [
        ...registered,
        "memory.read",
        ...BROWSER_TOOLS.filter(({ annotations }) => annotations?.readOnlyHint).map(({ name }) => browserToolId(name)),
      ].sort(),
    );
  });

  it("keeps MCP mounting readable while unmounting stays a write", () => {
    expect(READ_ONLY_AUTHORITY_TOOL_IDS.has("mcp.inspect")).toBe(true);
    expect(READ_ONLY_AUTHORITY_TOOL_IDS.has("mcp.invoke")).toBe(true);
    expect(READ_ONLY_AUTHORITY_TOOL_IDS.has("mcp.list")).toBe(true);
    
    
    expect(READ_ONLY_AUTHORITY_TOOL_IDS.has("mcp.enable")).toBe(true);
    expect(READ_ONLY_AUTHORITY_TOOL_IDS.has("mcp.disable")).toBe(false);
    const mutability = new Map(
      toolRegistry.list().map((tool) => [tool.id, tool.mutability]),
    );
    expect(mutability.get("mcp.inspect")).toBe("read");
    expect(mutability.get("mcp.invoke")).toBe("read");
    expect(mutability.get("mcp.list")).toBe("read");
    expect(mutability.get("mcp.enable")).toBe("read");
    expect(mutability.get("mcp.disable")).toBe("write");
  });
});

describe("deployment resolution", () => {
  const cloud = {
    localClient: false,
    delegatedToken: true,
    gatewayCallback: false,
    gatewayTools: new Set<string>(),
  };

  it("keeps kernel and host tools on every deployment", () => {
    const reachable = new Set(resolveReachableTools("cloud", cloud));
    for (const [id, spec] of Object.entries(TOOL_PLACEMENTS))
      expect(reachable.has(id), id).toBe(
        spec.placement === "kernel" || spec.placement === "host",
      );
  });

  it("excludes client and authority-without-callback on cloud", () => {
    const reachable = new Set(resolveReachableTools("cloud", cloud));
    for (const [id, spec] of Object.entries(TOOL_PLACEMENTS))
      if (spec.placement === "client" || spec.placement === "authority")
        expect(reachable.has(id), id).toBe(false);
    
    const leaked = resolveReachableTools("cloud", {
      ...cloud,
      localClient: true,
    });
    expect(leaked.some((id) => placementFor(id) === "client")).toBe(false);
  });

  it("declares an authority tool only when the callback and allowlist both permit it", () => {
    const gatewayTools = ["session.list", "session.read"];
    const withoutCallback = new Set(
      resolveReachableTools("cloud", {
        ...cloud,
        gatewayTools: new Set(gatewayTools),
      }),
    );
    const withCallback = new Set(
      resolveReachableTools("cloud", {
        ...cloud,
        gatewayCallback: true,
        gatewayTools: new Set(gatewayTools),
      }),
    );
    for (const toolId of gatewayTools) {
      expect(withoutCallback.has(toolId), toolId).toBe(false);
      expect(withCallback.has(toolId), toolId).toBe(true);
    }
    const omitted = new Set(
      resolveReachableTools("cloud", {
        ...cloud,
        gatewayCallback: true,
        gatewayTools: new Set(["session.list"]),
      }),
    );
    expect(omitted.has("session.list")).toBe(true);
    expect(omitted.has("session.read")).toBe(false);
  });

  it("reaches every placement locally and keeps the device tool off cloud", () => {
    const local = {
      localClient: true,
      delegatedToken: false,
      gatewayCallback: true,
      gatewayTools: new Set(LOCAL_GATEWAY_DEFAULT_TOOL_IDS),
    };
    expect(new Set(resolveReachableTools("local", local))).toEqual(
      new Set(Object.keys(TOOL_PLACEMENTS)),
    );
    const both = {
      ...local,
      gatewayTools: new Set(["computer.use", "session.list"]),
    };
    expect(
      resolveReachableTools("local", both, ["computer.use", "session.list"]),
    ).toEqual(["computer.use", "session.list"]);
    expect(
      resolveReachableTools(
        "cloud",
        { ...both, localClient: false, delegatedToken: true },
        ["computer.use", "session.list"],
      ),
    ).toEqual(["session.list"]);
    const headless = resolveReachableTools("local", {
      ...local,
      localClient: false,
    });
    expect(headless.some((id) => placementFor(id) === "client")).toBe(false);
  });

  it("reaches the composed super, memory and closeout tools on the local default", () => {
    const ids = [
      "super.plan",
      "super.message",
      "super.close",
      "super.clear",
      "memory.read",
      "memory.write",
      "closeout.report",
    ];
    const local = resolveDeploymentCapabilities("local");
    expect(resolveReachableTools("local", local, ids)).toEqual(ids);
    
    const cloud = {
      localClient: false,
      delegatedToken: true,
      gatewayCallback: false,
      gatewayTools: new Set<string>(),
    };
    expect(resolveReachableTools("cloud", cloud, ids)).toEqual([]);
  });
});

describe("host gateway allowlist", () => {
  it("reads the same variables as the tool host", () => {
    process.env.SYNAX_DEPLOYMENT = "cloud";
    process.env.SYNAX_TOOL_HOST_GATEWAY_URL = "https://gateway.example/tools";
    process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = JSON.stringify(["session.list"]);

    const capabilities = resolveDeploymentCapabilities();
    expect(capabilities.gatewayCallback).toBe(true);
    expect(capabilities.gatewayTools).toEqual(new Set(["session.list"]));
    const reachable = new Set(resolveReachableTools("cloud", capabilities));
    expect(reachable.has("session.list")).toBe(true);
    expect(reachable.has("session.read")).toBe(false);
  });

  it("serves the local authority default when the allowlist is unset", () => {
    delete process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS;
    delete process.env.SYNAX_TOOL_HOST_GATEWAY_URL;

    expect(LOCAL_GATEWAY_DEFAULT_TOOL_IDS).toContain("computer.use");
    const capabilities = resolveDeploymentCapabilities("local");
    expect(
      resolveReachableTools("local", capabilities, [
        "session.list",
        "computer.use",
      ]),
    ).toEqual(["session.list", "computer.use"]);
  });

  it("drops authority tools an explicit allowlist omits", () => {
    process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = JSON.stringify([
      "computer.use",
    ]);

    const capabilities = resolveDeploymentCapabilities("local");
    expect(
      resolveReachableTools("local", capabilities, [
        "session.list",
        "computer.use",
      ]),
    ).toEqual(["computer.use"]);
  });
});

describe("routing", () => {
  it("matches the sidecar native router list", () => {
    const native = sidecarNativeNames();
    expect([...native].sort()).toEqual([...SIDECAR_NATIVE_TOOL_NAMES].sort());
    for (const tool of toolRegistry.list()) {
      if (placementFor(tool.id) !== "kernel") continue;
      expect(engineRouteFor(tool.id) === "native", tool.id).toBe(
        native.has(tool.id),
      );
    }
    
    for (const name of native) {
      if (["echo", "stat-batch", "grep.search"].includes(name)) continue;
      expect(placementFor(name), name).toBe("kernel");
    }
  });

  it("declares only routes the engine protocol knows", () => {
    for (const tool of toolRegistry.list())
      expect(engineRouteFor(tool.id), tool.id).toMatch(/^(native|rpc)$/);
  });

  it("keeps authority on this wave's rpc peer and excludes client tools", () => {
    expect(routeFor("kernel")).toBe("native");
    expect(routeFor("host")).toBe("rpc");
    expect(routeFor("authority")).toBe("gateway");
    expect(routeFor("client")).toBe("excluded");
    
    expect(engineRouteFor("session.read")).toBe("rpc");
    expect(engineRouteFor("computer.use")).toBe("rpc");
  });
});

describe("deployment capabilities", () => {
  it("defaults to a local deployment whose gateway is itself", () => {
    delete process.env.SYNAX_DEPLOYMENT;
    delete process.env.SYNAX_TOOL_HOST_GATEWAY_URL;
    delete process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS;
    expect(resolveDeploymentCapabilities()).toEqual({
      localClient: true,
      delegatedToken: false,
      gatewayCallback: true,
      gatewayTools: new Set(LOCAL_GATEWAY_DEFAULT_TOOL_IDS),
    });
  });

  it("gives cloud a delegated token and no client or callback by default", () => {
    process.env.SYNAX_DEPLOYMENT = "cloud";
    delete process.env.SYNAX_TOOL_HOST_GATEWAY_URL;
    delete process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS;
    expect(resolveDeploymentCapabilities()).toEqual({
      localClient: false,
      delegatedToken: true,
      gatewayCallback: false,
      gatewayTools: new Set(),
    });
  });

  it("enables the authority callback from the host URL and allowlist", () => {
    process.env.SYNAX_DEPLOYMENT = "cloud";
    process.env.SYNAX_TOOL_HOST_GATEWAY_URL = "https://gateway.example/tools";
    process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = JSON.stringify([
      { name: "session.list" },
      "computer.use",
    ]);
    expect(resolveDeploymentCapabilities()).toMatchObject({
      localClient: false,
      delegatedToken: true,
      gatewayCallback: true,
    });
    expect(resolveDeploymentCapabilities().gatewayTools).toEqual(
      new Set(["session.list", "computer.use"]),
    );
  });

  it("keeps cloud unreachable without an origin or a non-empty allowlist", () => {
    process.env.SYNAX_DEPLOYMENT = "cloud";
    process.env.SYNAX_TOOL_HOST_GATEWAY_URL = "https://gateway.example/tools";
    process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = "[]";
    expect(resolveDeploymentCapabilities().gatewayCallback).toBe(false);
    delete process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS;
    expect(resolveDeploymentCapabilities().gatewayCallback).toBe(false);
    process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = JSON.stringify(["session.list"]);
    delete process.env.SYNAX_TOOL_HOST_GATEWAY_URL;
    expect(resolveDeploymentCapabilities().gatewayCallback).toBe(false);
  });
});
