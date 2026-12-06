export const FROZEN_TOOL_SURFACE_METADATA = "frozenToolSurface";
export const FROZEN_TOOL_SURFACE_VERSION = 1;

export interface FrozenToolSurface {
  version: typeof FROZEN_TOOL_SURFACE_VERSION;
  toolIds: string[];
  directoryText: string;
  directoryIds: string[];
}

export function readFrozenToolSurface(value: unknown): FrozenToolSurface | null {
  const stored = value as Partial<FrozenToolSurface> | undefined;
  if (
    !stored ||
    stored.version !== FROZEN_TOOL_SURFACE_VERSION ||
    !Array.isArray(stored.toolIds) ||
    typeof stored.directoryText !== "string" ||
    !Array.isArray(stored.directoryIds)
  ) {
    return null;
  }
  return {
    version: FROZEN_TOOL_SURFACE_VERSION,
    toolIds: stored.toolIds.filter((id) => typeof id === "string"),
    directoryText: stored.directoryText,
    directoryIds: stored.directoryIds.filter((id) => typeof id === "string"),
  };
}


export function gatewayCapabilitiesPrompt(directoryText: string): string {
  return [
    "## Native capabilities",
    "This session's tool list is fixed at start: core tools, mcp.invoke when MCP is in play, and any role-resident tools. Individual MCP schemas are not declared in tools[] and the list does not grow or shrink during the session.",
    "Call a directory id with mcp.invoke({ toolId, args }). The runtime resolves its schema, validates arguments, and executes the tool under that tool's permission contract. You do not need agent.discover first when you already know the id.",
    "Unknown ids return a structured error plus neighbouring directory entries. agent.discover still browses or returns a full schema card; that result stays in this turn's history and does not change tools[] or the frozen prefix.",
    `Frozen MCP directory (group, count, seed ids with a one-line when): ${directoryText}.`,
    "Use agent.execute (Code Mode) only when one program needs at least two tool calls whose intermediate results must be filtered, joined or aggregated before returning to you; a single tool call belongs to that tool directly. Submit a JavaScript async function body and await tools.call(runtimeToolId, args). To call an MCP tool from a program, use tools.call('mcp.invoke', { toolId, args }). Intermediate results stay in the audit journal. Shell, process, browser, git and workflow tools keep their own host approval lifecycle, so call them directly, outside any program.",
  ].join("\n");
}
