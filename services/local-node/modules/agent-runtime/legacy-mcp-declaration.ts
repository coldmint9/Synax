






export const LEGACY_MCP_TOOL_DECLARATION_ENV = "SYNAX_LEGACY_MCP_TOOL_DECLARATION";

export function legacyMcpToolDeclarationEnabled(): boolean {
  return process.env[LEGACY_MCP_TOOL_DECLARATION_ENV] === "1";
}
