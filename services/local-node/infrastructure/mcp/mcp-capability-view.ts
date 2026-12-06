import type { McpServerConfig } from "../runtime/config/config-types.js";
import { builtinMcpManifest } from "../runtime/config/builtin-mcp-servers.js";
import type { McpManifestTool } from "./mcp-manifest-types.js";
import {
  readMcpToolManifest,
  sanitizeManifestSummary,
  sanitizeManifestToolName,
} from "./mcp-tool-manifest.js";

export type McpCapabilitySource = "live" | "manifest" | "shipped" | "none";


export interface McpCapabilityView {
  capabilities: "known" | "unknown";
  source: McpCapabilitySource;
  
  count: number;
  tools: readonly McpManifestTool[];
  capturedAt?: string;
  truncated: boolean;
}

export interface McpLiveTool {
  name: string;
  description?: string;
  readOnlyHint?: boolean;
}

function liveRows(tools: readonly McpLiveTool[]): McpManifestTool[] {
  const seen = new Set<string>();
  const rows: McpManifestTool[] = [];
  for (const tool of tools) {
    const name = sanitizeManifestToolName(tool.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    rows.push({
      name,
      summary: sanitizeManifestSummary(tool.description),
      ...(tool.readOnlyHint === true ? { readOnly: true as const } : {}),
    });
  }
  return rows;
}






export function capabilityViewForServer(
  config: McpServerConfig,
  options: { live?: { ready: boolean; tools: readonly McpLiveTool[] } } = {},
): McpCapabilityView {
  if (options.live?.ready) {
    const tools = liveRows(options.live.tools);
    return {
      capabilities: "known",
      source: "live",
      count: tools.length,
      tools,
      truncated: false,
    };
  }
  const manifest = readMcpToolManifest(config);
  if (manifest) {
    return {
      capabilities: "known",
      source: "manifest",
      count: manifest.toolCount,
      tools: manifest.tools,
      capturedAt: manifest.capturedAt,
      truncated: manifest.truncated,
    };
  }
  const shipped = builtinMcpManifest(config.id);
  if (shipped) {
    return {
      capabilities: "known",
      source: "shipped",
      count: shipped.tools.length,
      tools: shipped.tools,
      truncated: false,
    };
  }
  return {
    capabilities: "unknown",
    source: "none",
    count: 0,
    tools: [],
    truncated: false,
  };
}

export type BoundedCapabilityView = Omit<McpCapabilityView, "truncated"> & {
  
  truncated: number;
};





export function boundCapabilityView(
  view: McpCapabilityView,
  maxTools = 24,
  maxChars = 3_000,
): BoundedCapabilityView {
  const tools = view.tools.slice(0, Math.max(0, maxTools)).map((tool) => ({ ...tool }));
  const payload = () => ({
    capabilities: view.capabilities,
    source: view.source,
    count: view.count,
    tools,
    ...(view.capturedAt ? { capturedAt: view.capturedAt } : {}),
    truncated: Math.max(0, view.count - tools.length),
  });
  while (tools.length > 0 && JSON.stringify(payload()).length > maxChars) tools.pop();
  return payload();
}
