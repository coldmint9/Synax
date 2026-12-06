





import { isMcpServerToolName } from "../../../tool-host/providers/mcp/mcp-names.js";
import type { AgentSession } from "./contracts.js";
import type { AgentRuntimeStore } from "./session-store.js";

export const INHERIT_HINTS_METADATA = "inheritHints";

export interface InheritHints {
  mcpToolIds: string[];
}

interface ToolCallLike {
  toolId?: string;
}

export function collectParentMcpHints(
  store: AgentRuntimeStore,
  parent: AgentSession,
  options: { limit?: number; allowedIds?: ReadonlySet<string> } = {},
): string[] {
  const limit = options.limit ?? 16;
  const seen = new Set<string>();
  const ids: string[] = [];
  const push = (id: string) => {
    if (!isMcpServerToolName(id) || seen.has(id)) return;
    if (options.allowedIds && !options.allowedIds.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  try {
    const records = store.listToolCalls(parent.id) as ToolCallLike[];
    for (const record of records) {
      if (typeof record.toolId === "string") push(record.toolId);
      if (ids.length >= limit) break;
    }
  } catch {
    
  }
  return ids;
}

export function writeInheritHints(
  store: AgentRuntimeStore,
  parent: AgentSession,
  childId: string,
  allowedIds?: ReadonlySet<string>,
): InheritHints {
  const hints: InheritHints = { mcpToolIds: collectParentMcpHints(store, parent, { allowedIds }) };
  store.updateSessionMetadata(childId, { [INHERIT_HINTS_METADATA]: hints });
  return hints;
}

export function readInheritHints(session: AgentSession): InheritHints | null {
  const stored = session.sessionMetadata?.[INHERIT_HINTS_METADATA] as Partial<InheritHints> | undefined;
  if (!stored || !Array.isArray(stored.mcpToolIds)) return null;
  const mcpToolIds = stored.mcpToolIds.filter((id) => typeof id === "string" && isMcpServerToolName(id));
  return mcpToolIds.length ? { mcpToolIds } : { mcpToolIds: [] };
}


export function renderInheritHintsSection(session: AgentSession): string | null {
  const hints = readInheritHints(session);
  if (!hints?.mcpToolIds.length) return null;
  return [
    "## Inherited MCP hints",
    "The parent session used these MCP ids. They are hints only: this session's tools[] is the gateway set. Call them with mcp.invoke when needed; they are not pre-declared as individual tools.",
    JSON.stringify(hints.mcpToolIds),
  ].join("\n");
}
