









import { toModelToolName } from "../local-node/modules/agent-runtime/loop-ai-tools.js";
import {
  CUA_SERVER_ID,
  LEGACY_CUA_SERVER_ID,
} from "../local-node/infrastructure/mcp/runtime-cua-config.js";
import { isBrowserMcpTool } from "../mcp/browser/browser-manifest.js";
import { isMcpServerToolName } from "./providers/mcp/mcp-names.js";
import { COMMAND_MANAGE_TOOL_ID } from "./providers/workspace/async-commands.js";
import {
  workspaceTools,
  type WorkspaceToolCatalogOptions,
} from "./providers/workspace/catalog.js";

export type StaticHostToolCatalogOptions = WorkspaceToolCatalogOptions;









function staticHostToolIds(options: StaticHostToolCatalogOptions): string[] {
  return [
    ...workspaceTools(options).map((tool) => tool.id),
    
    
    
    
    COMMAND_MANAGE_TOOL_ID,
  ];
}





export function staticHostToolNames(
  options: StaticHostToolCatalogOptions = {},
): string[] {
  const names = new Set<string>();
  for (const id of staticHostToolIds(options)) {
    names.add(id);
    names.add(toModelToolName(id, true));
  }
  return [...names].sort();
}













export function isDiscoverableHostToolName(name: string): boolean {
  if (isCuaServerToolId(name) || isBrowserMcpTool(name)) return false;
  return isMcpServerToolName(name);
}


function isCuaServerToolId(name: string): boolean {
  return name.startsWith(`mcp.${CUA_SERVER_ID}.`) ||
    name.startsWith(`mcp.${LEGACY_CUA_SERVER_ID}.`);
}
