











export const MCP_LIST_TOOL_ID = "mcp.list";
export const MCP_INSPECT_TOOL_ID = "mcp.inspect";
export const MCP_ENABLE_TOOL_ID = "mcp.enable";
export const MCP_DISABLE_TOOL_ID = "mcp.disable";
export const MCP_INVOKE_TOOL_ID = "mcp.invoke";








export const MCP_CONTROL_TOOL_IDS: ReadonlySet<string> = new Set([
  MCP_LIST_TOOL_ID,
  MCP_INSPECT_TOOL_ID,
  MCP_ENABLE_TOOL_ID,
  MCP_DISABLE_TOOL_ID,
  MCP_INVOKE_TOOL_ID,
]);


export function isMcpServerToolName(name: string): boolean {
  if (MCP_CONTROL_TOOL_IDS.has(name)) return false;
  
  
  
  if (!name.startsWith("mcp.")) return false;
  const parts = name.split(".");
  return parts.length >= 3 && parts.every((part) => part.length > 0);
}
