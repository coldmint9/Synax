import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { compareSessionsByCreatedAt } from "./sessionBuckets";
import type { SessionTreeNode } from "./useSessionList";









export interface ForkForestOptions {
  
  collapsed: ReadonlySet<string>;
  
  selectedId: string | null;
  





  nestUnderPinned: boolean;
}


export function forkedFromSessionId(session: AgentSession): string | null {
  const value = session.sessionMetadata?.forkedFromSessionId;
  return typeof value === "string" && value.trim() ? value : null;
}

export function isForkedSession(session: AgentSession): boolean {
  return forkedFromSessionId(session) !== null;
}

function isPinned(session: AgentSession): boolean {
  return session.sessionMetadata?.pinned === true;
}









export function buildForkForest(
  sessions: readonly AgentSession[],
  options: ForkForestOptions,
): SessionTreeNode[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const parentIdOf = (session: AgentSession): string | null => {
    const id = forkedFromSessionId(session);
    return id && id !== session.id ? id : null;
  };
  
  
  const inCycle = (session: AgentSession): boolean => {
    const seen = new Set([session.id]);
    let id = parentIdOf(session);
    while (id) {
      if (seen.has(id)) return true;
      seen.add(id);
      const parent = byId.get(id);
      id = parent ? parentIdOf(parent) : null;
    }
    return false;
  };
  const childrenByParent = new Map<string, AgentSession[]>();
  const roots: AgentSession[] = [];
  for (const session of sessions) {
    const parentId = parentIdOf(session);
    const parent = parentId ? byId.get(parentId) : undefined;
    const nested =
      parent !== undefined &&
      !inCycle(session) &&
      !isPinned(session) &&
      (options.nestUnderPinned || !isPinned(parent));
    if (!nested) {
      roots.push(session);
      continue;
    }
    const siblings = childrenByParent.get(parent.id);
    if (siblings) siblings.push(session);
    else childrenByParent.set(parent.id, [session]);
  }

  const build = (
    session: AgentSession,
    depth: number,
    ancestors: ReadonlySet<string>,
    isLastChild: boolean,
    hasNextSibling: boolean,
  ): SessionTreeNode => {
    
    
    const trail = new Set(ancestors).add(session.id);
    const childSessions = (childrenByParent.get(session.id) ?? [])
      .filter((child) => !trail.has(child.id))
      .sort(compareSessionsByCreatedAt);
    const children = childSessions.map((child, index) =>
      build(
        child,
        depth + 1,
        trail,
        index === childSessions.length - 1,
        index < childSessions.length - 1,
      ),
    );
    const descendantSelected =
      options.selectedId !== null &&
      children.some(
        (child) =>
          child.session.id === options.selectedId || child.descendantSelected,
      );
    return {
      session,
      depth,
      children,
      
      
      expanded: !options.collapsed.has(session.id) || descendantSelected,
      isLastChild,
      hasNextSibling,
      descendantSelected,
    };
  };

  return roots.map((session, index) =>
    build(
      session,
      0,
      new Set(),
      index === roots.length - 1,
      index < roots.length - 1,
    ),
  );
}







export function flattenForkForest(
  nodes: readonly SessionTreeNode[],
): SessionTreeNode[] {
  const rows: SessionTreeNode[] = [];
  const walk = (node: SessionTreeNode): void => {
    rows.push(node);
    if (!node.expanded) return;
    for (const child of node.children) walk(child);
  };
  for (const node of nodes) walk(node);
  return rows;
}
