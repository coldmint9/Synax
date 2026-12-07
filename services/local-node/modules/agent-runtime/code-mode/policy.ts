import { isBrowserMcpTool } from "../../../../mcp/browser/browser-manifest.js";
import type { CodeModeSettings } from "../../../infrastructure/runtime/config/project-settings-types.js";
import { getProjectSettings } from "../../../infrastructure/runtime/config/project-settings-store.js";
import { CUA_SERVER_ID } from "../../../infrastructure/mcp/runtime-cua-config.js";
import type { AgentSession, RegisteredTool } from "../contracts.js";
import { isToolWithdrawn } from "../withdrawn-tools.js";
import { MCP_INVOKE_TOOL_ID, isMcpServerToolName } from "../../../../tool-host/providers/mcp/mcp-names.js";
import { legacyMcpToolDeclarationEnabled } from "../legacy-mcp-declaration.js";

export const CODE_TOOL_IDS = new Set(["code.tools", "code.run", "code.wait"]);
const LOCAL_COMPOSITION_TOOLS = new Set([
  "code.result",
  "file.read",
  "file.list",
  "file.glob",
  "rg",
  "diff.read",
  "context.read",
  "session.list",
  "session.status",
  "session.read",
  "session.search",
  "file.write",
  "file.edit",
  "file.multi_edit",
  MCP_INVOKE_TOOL_ID,
]);
export function codeModeEnabled(
  session: AgentSession,
  _settings?: CodeModeSettings,
): boolean {
  const backend = session.sessionMetadata?.backend as
    | { id?: string }
    | undefined;
  if (
    (backend?.id && backend.id !== "native")
  )
    return false;
  return true;
}
function approvedMcpComposition(
  tool: Omit<RegisteredTool, "execute">,
  config?: CodeModeSettings,
): boolean {
  
  
  return (
    tool.category === "mcp" &&
    tool.mutability === "read" &&
    tool.codeModeReadOnly === true &&
    !tool.id.startsWith(`mcp.${CUA_SERVER_ID}.`) &&
    !isBrowserMcpTool(tool.id) &&
    (config?.mcpTools ?? []).includes(tool.id)
  );
}

export function canComposeTool(
  session: AgentSession,
  tool: Omit<RegisteredTool, "execute">,
  settings?: CodeModeSettings,
): boolean {
  const config = settings ?? getProjectSettings(session.projectId).codeMode;
  if (!codeModeEnabled(session, config))
    return false;
  
  if (isToolWithdrawn(tool.id)) return false;
  if (LOCAL_COMPOSITION_TOOLS.has(tool.id)) return true;
  
  
  if (!legacyMcpToolDeclarationEnabled() && isMcpServerToolName(tool.id)) return false;
  return approvedMcpComposition(tool, config);
}


export function canInvokeMcpFromCodeMode(
  session: AgentSession,
  tool: Omit<RegisteredTool, "execute">,
  settings?: CodeModeSettings,
): boolean {
  const config = settings ?? getProjectSettings(session.projectId).codeMode;
  if (!codeModeEnabled(session, config) || isToolWithdrawn(tool.id)) return false;
  return approvedMcpComposition(tool, config);
}
