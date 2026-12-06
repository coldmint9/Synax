import type { AgentSession } from "../../adapters/transport/agentRuntime";
import type { SessionGroup, SessionTreeNode } from "./useSessionList";
import { summarizeSessionDots } from "./sessionStatusDot";
import { isSessionCompactionRunning } from "./sessionComposerState";

export interface IntentGroupOptions {
  
  uncategorized: string;
  
  isUnread: (session: AgentSession) => boolean;
  




  flatten?: (nodes: readonly SessionTreeNode[]) => SessionTreeNode[];
}

function readIntentCategory(
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  const value = metadata?.intentCategory;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}








export function buildIntentSessionGroups(
  nodes: SessionTreeNode[],
  options: IntentGroupOptions,
): SessionGroup[] {
  const buckets = new Map<string, SessionTreeNode[]>();
  const order: string[] = [];
  for (const node of nodes) {
    const label =
      readIntentCategory(node.session.sessionMetadata) ?? options.uncategorized;
    const rows = buckets.get(label);
    if (rows) rows.push(node);
    else {
      buckets.set(label, [node]);
      order.push(label);
    }
  }

  const groups: SessionGroup[] = order.map((label) => {
    const roots = buckets.get(label) ?? [];
    const rows = options.flatten ? options.flatten(roots) : roots;
    return {
      key: `intent:${label}`,
      label,
      sessions: rows,
      collapsible: true,
      statusCounts: summarizeSessionDots(
        rows.map((node) => ({
          status: node.session.status,
          unread: options.isUnread(node.session),
          compacting: isSessionCompactionRunning(node.session),
        })),
      ),
      collapsed: false,
      count: rows.length,
    };
  });

  
  const uncategorized = groups.findIndex(
    (group) => group.label === options.uncategorized,
  );
  if (uncategorized >= 0) groups.push(...groups.splice(uncategorized, 1));
  return groups;
}
