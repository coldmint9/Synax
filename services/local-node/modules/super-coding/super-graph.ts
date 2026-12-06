









import {
  SUPER_MAX_MESSAGES_PER_NODE,
  admitLimit,
  isSuperControllerNode,
  isSuperNodeActive,
  isSuperNodeWaiting,
  isSuperRunOpen,
  liveNodeCount,
  superConcurrencyLimit,
  type SuperEdge,
  type SuperGraph,
  type SuperNode,
  type SuperNodeMessage,
  type SuperNodeStatus,
  type SuperPhase,
} from "../../../../packages/contracts/super-coding.js";


export const SUPER_VERIFY_NODE_ID = "verify";

export type SuperAdmitCode = "DUP_ID" | "NO_PARENT" | "CYCLE" | "BUDGET";

export interface SuperAdmitRejection {
  ok: false;
  code: SuperAdmitCode;
  
  action: string;
  message: string;
}

export type SuperAdmitResult = { ok: true } | SuperAdmitRejection;

export interface SuperNodeStatusPatch {
  status: SuperNodeStatus;
  childSessionId?: string | null;
  summary?: string | null;
  error?: string | null;
  model?: string;
  effort?: SuperNode["effort"];
  kind?: SuperNode["kind"];
  mapItemIds?: string[];
}

export function isFinishedNode(status: SuperNodeStatus): boolean {
  return (
    status === "completed" || status === "failed" || status === "cancelled"
  );
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function nextGraph(
  graph: SuperGraph,
  patch: Partial<SuperGraph>,
  now: string,
): SuperGraph {
  return { ...graph, ...patch, rev: graph.rev + 1, updatedAt: now };
}

export function graphNode(
  graph: Pick<SuperGraph, "nodes">,
  nodeId: string,
): SuperNode | undefined {
  return graph.nodes.find((node) => node.id === nodeId);
}


export function dependenciesOf(
  graph: Pick<SuperGraph, "edges">,
  nodeId: string,
): string[] {
  return unique(
    graph.edges
      .filter((edge) => edge.kind === "dependency" && edge.to === nodeId)
      .map((edge) => edge.from),
  );
}


export function dependentsOf(
  graph: Pick<SuperGraph, "edges">,
  nodeId: string,
): string[] {
  return unique(
    graph.edges
      .filter((edge) => edge.kind === "dependency" && edge.from === nodeId)
      .map((edge) => edge.to),
  );
}











export function failGraph(
  graph: SuperGraph,
  input: { fromNodeId: string; reason: string; now: string },
): SuperGraph {
  const tainted = new Set<string>([input.fromNodeId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const edge of graph.edges) {
      if (edge.kind !== "dependency" || !tainted.has(edge.from)) continue;
      if (tainted.has(edge.to)) continue;
      tainted.add(edge.to);
      grew = true;
    }
  }
  const nodes = graph.nodes.map((node) => {
    if (node.id === input.fromNodeId) return node;
    if (!tainted.has(node.id) || node.status !== "queued") return node;
    return {
      ...node,
      status: "failed" as const,
      error: `Upstream node ${input.fromNodeId} failed.`,
      updatedAt: input.now,
    };
  });
  return nextGraph(
    graph,
    { nodes, phase: "failed", phaseError: input.reason },
    input.now,
  );
}












export function graphStall(
  graph: Pick<SuperGraph, "phase" | "nodes">,
): { reason: string; failedNodeId: string | null } | null {
  if (graph.phase !== "planning" && graph.phase !== "running") return null;
  const live = graph.nodes.some(
    (node) => node.status === "running" || isSuperNodeWaiting(node.status),
  );
  if (live) return null;
  const failed = graph.nodes.find((node) => node.status === "failed");
  if (failed) {
    return {
      failedNodeId: failed.id,
      reason: `Node ${failed.id} failed (${failed.error ?? "no reason recorded"}) and no node is left running; the graph cannot make progress.`,
    };
  }
  const queued = graph.nodes
    .filter((node) => node.status === "queued")
    .map((node) => node.id);
  if (!queued.length) return null;
  return {
    failedNodeId: null,
    reason: `No node can start and no node is running: ${queued.join(", ")} cannot make progress.`,
  };
}









export function markUnhandledFailure(
  graph: SuperGraph,
  reason: string,
  now: string,
): SuperGraph {
  if (graph.phaseError === reason) return graph;
  return nextGraph(graph, { phaseError: reason }, now);
}






export function stallGraph(
  graph: SuperGraph,
  input: { reason: string; now: string },
): SuperGraph {
  const nodes = graph.nodes.map((node) =>
    node.status === "queued"
      ? {
          ...node,
          status: "failed" as const,
          error: input.reason,
          updatedAt: input.now,
        }
      : node,
  );
  return nextGraph(
    graph,
    { nodes, phase: "failed", phaseError: input.reason },
    input.now,
  );
}










export function missedFailure(
  graph: Pick<SuperGraph, "phase" | "nodes" | "phaseError">,
): { reason: string; failedNodeId: string } | null {
  if (graph.phase !== "planning" && graph.phase !== "running") return null;
  const hasQueued = graph.nodes.some((node) => node.status === "queued");
  if (!hasQueued && !graph.phaseError) return null;
  const stall = graphStall(graph);
  if (!stall?.failedNodeId) return null;
  return { reason: stall.reason, failedNodeId: stall.failedNodeId };
}


export function occupyingNodeCount(graph: Pick<SuperGraph, "nodes">): number {
  return graph.nodes.filter(
    (node) =>
      (node.status === "running" || isSuperNodeWaiting(node.status)) &&
      (Boolean(node.childSessionId) || !isSuperControllerNode(node)),
  ).length;
}








export interface SuperDependencyIndex {
  
  requires: Map<string, string[]>;
  
  status: Map<string, SuperNodeStatus>;
}

export function buildDependencyIndex(
  graph: Pick<SuperGraph, "nodes" | "edges">,
): SuperDependencyIndex {
  const requires = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== "dependency") continue;
    const list = requires.get(edge.to);
    if (!list) requires.set(edge.to, [edge.from]);
    else if (!list.includes(edge.from)) list.push(edge.from);
  }
  const status = new Map<string, SuperNodeStatus>();
  for (const node of graph.nodes) status.set(node.id, node.status);
  return { requires, status };
}

export interface SuperReadyRound {
  
  limit: number;
  
  occupying: number;
  
  slots: number;
  
  ready: SuperNode[];
  



  blocked: string[];
}










export function planReadyRound(
  graph: Pick<SuperGraph, "nodes" | "edges" | "maxConcurrent" | "verifyNodeId">,
  index: SuperDependencyIndex = buildDependencyIndex(graph),
): SuperReadyRound {
  const limit = superConcurrencyLimit(graph);
  const occupying = occupyingNodeCount(graph);
  const slots = Math.max(0, limit - occupying);
  const ready: SuperNode[] = [];
  const blocked: string[] = [];
  
  if (graph.verifyNodeId) {
    const verify = graph.nodes.find(
      (node) => node.id === graph.verifyNodeId && node.status === "queued",
    );
    if (verify && slots > 0) ready.push(verify);
    return { limit, occupying, slots, ready, blocked };
  }
  if (slots === 0) return { limit, occupying, slots, ready, blocked };
  for (const node of graph.nodes) {
    if (node.status !== "queued") continue;
    let runnable = true;
    for (const id of index.requires.get(node.id) ?? []) {
      const status = index.status.get(id);
      if (status === "completed") continue;
      
      
      if (
        status === undefined ||
        status === "failed" ||
        status === "cancelled" ||
        status === "archived"
      )
        blocked.push(node.id);
      runnable = false;
      break;
    }
    if (runnable && ready.length < slots) ready.push(node);
  }
  return { limit, occupying, slots, ready, blocked };
}





export function createsCycle(
  graph: Pick<SuperGraph, "edges">,
  nodeId: string,
  requires: readonly string[],
): boolean {
  if (requires.includes(nodeId)) return true;
  const adjacency = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== "dependency") continue;
    const dependents = adjacency.get(edge.from) ?? [];
    dependents.push(edge.to);
    adjacency.set(edge.from, dependents);
  }
  const reachable = new Set<string>();
  const stack = [...(adjacency.get(nodeId) ?? [])];
  while (stack.length) {
    const id = stack.pop() as string;
    if (reachable.has(id)) continue;
    reachable.add(id);
    stack.push(...(adjacency.get(id) ?? []));
  }
  return requires.some((id) => reachable.has(id));
}






export function admitNode(
  graph: Pick<SuperGraph, "nodes" | "edges" | "maxNodes">,
  node: Pick<SuperNode, "id" | "depth">,
  requires: readonly string[],
): SuperAdmitResult {
  if (graph.nodes.some((existing) => existing.id === node.id))
    return {
      ok: false,
      code: "DUP_ID",
      message: `Node ${node.id} already exists in this graph.`,
      action: `Inspect node ${node.id} instead of planning a second node with that id.`,
    };
  const parentId = requires[0];
  const known = (id: string) => graph.nodes.some((existing) => existing.id === id);
  const dangling = requires.filter((id) => id !== node.id && !known(id));
  if (
    (node.depth > 0 && !(parentId && known(parentId))) ||
    dangling.length > 0
  )
    return {
      ok: false,
      code: "NO_PARENT",
      message: `Node ${node.id} needs a parent node that is already in the graph${(dangling[0] ?? parentId) ? ` (missing ${dangling[0] ?? parentId})` : ""}.`,
      action: `Plan the parent node first, then list its id in requires.`,
    };
  if (createsCycle(graph, node.id, requires))
    return {
      ok: false,
      code: "CYCLE",
      message: `Node ${node.id} would depend on itself through ${requires.join(", ")}.`,
      action: `Remove the back-edge; requires may only point at upstream nodes.`,
    };
  const used = liveNodeCount(graph);
  const limit = admitLimit(graph);
  if (used >= limit)
    return {
      ok: false,
      code: "BUDGET",
      message: `Node budget is full: ${used}/${limit} slots in use (failed and archived nodes already released theirs; one slot stays reserved for verification).`,
      action: `Call super.close to archive the completed nodes, then plan again.`,
    };
  return { ok: true };
}





export function archiveNode(
  graph: SuperGraph,
  nodeId: string,
  now: string,
): SuperGraph {
  const node = graphNode(graph, nodeId);
  if (!node || !isFinishedNode(node.status)) return graph;
  return nextGraph(
    graph,
    {
      nodes: graph.nodes.map((entry) =>
        entry.id === nodeId
          ? { ...entry, status: "archived" as const, updatedAt: now }
          : entry,
      ),
    },
    now,
  );
}






export function closeGraph(
  graph: SuperGraph,
  input: { now: string; verifyNode: SuperNode },
): SuperGraph {
  const verifyNodeId = graph.verifyNodeId ?? input.verifyNode.id;
  const existing = graphNode(graph, verifyNodeId);
  const nodes = graph.nodes.map((node) => {
    if (node.id === verifyNodeId) return node;
    return isFinishedNode(node.status)
      ? { ...node, status: "archived" as const, updatedAt: input.now }
      : node;
  });
  if (!existing)
    nodes.push({ ...input.verifyNode, id: verifyNodeId, updatedAt: input.now });
  const verifyStatus = existing?.status ?? input.verifyNode.status;
  const phase: SuperPhase = verifyStatus === "completed" ? "done" : "running";
  return nextGraph(
    graph,
    { nodes, phase, verifyNodeId },
    input.now,
  );
}

export function upsertNode(
  graph: SuperGraph,
  node: SuperNode,
  now: string,
): SuperGraph {
  const stamped = { ...node, updatedAt: now };
  const exists = graph.nodes.some((entry) => entry.id === node.id);
  return nextGraph(
    graph,
    {
      nodes: exists
        ? graph.nodes.map((entry) =>
            entry.id === node.id ? stamped : entry,
          )
        : [...graph.nodes, stamped],
    },
    now,
  );
}

export function upsertEdge(
  graph: SuperGraph,
  edge: SuperEdge,
  now: string,
): SuperGraph {
  const exists = graph.edges.some((entry) => entry.id === edge.id);
  return nextGraph(
    graph,
    {
      edges: exists
        ? graph.edges.map((entry) => (entry.id === edge.id ? edge : entry))
        : [...graph.edges, edge],
    },
    now,
  );
}

export function setNodeStatus(
  graph: SuperGraph,
  nodeId: string,
  patch: SuperNodeStatusPatch,
  now: string,
): SuperGraph {
  const target = graphNode(graph, nodeId);
  
  if (!target || !isSuperNodeActive(target.status)) return graph;
  return nextGraph(
    graph,
    {
      nodes: graph.nodes.map((node) =>
        node.id === nodeId ? { ...node, ...patch, updatedAt: now } : node,
      ),
    },
    now,
  );
}


export function appendNodeMessage(
  graph: SuperGraph,
  nodeId: string,
  message: SuperNodeMessage,
  now = new Date().toISOString(),
): SuperGraph {
  const node = graphNode(graph, nodeId);
  if (!node) return graph;
  const log = [...(node.messageLog ?? []), message].slice(
    -SUPER_MAX_MESSAGES_PER_NODE,
  );
  return {
    ...graph,
    rev: graph.rev + 1,
    updatedAt: now,
    nodes: graph.nodes.map((item) =>
      item.id === nodeId
        ? {
            ...item,
            messages: item.messages + 1,
            messageLog: log,
            updatedAt: now,
          }
        : item,
    ),
  };
}

export function addMessageCount(
  graph: SuperGraph,
  nodeId: string,
  now: string,
): SuperGraph {
  if (!graphNode(graph, nodeId)) return graph;
  return nextGraph(
    graph,
    {
      nodes: graph.nodes.map((node) =>
        node.id === nodeId
          ? { ...node, messages: node.messages + 1, updatedAt: now }
          : node,
      ),
    },
    now,
  );
}

export function markPhase(
  graph: SuperGraph,
  phase: SuperPhase,
  now: string,
): SuperGraph {
  if (graph.phase === phase) return graph;
  return nextGraph(graph, { phase }, now);
}












export function finalizeVerifiedRun(
  graph: SuperGraph,
  now: string,
): SuperGraph {
  if (!isSuperRunOpen(graph.phase) || !graph.verifyNodeId) return graph;
  const verify = graphNode(graph, graph.verifyNodeId);
  if (verify?.status !== "completed") return graph;
  if (graph.nodes.some((node) => isSuperNodeActive(node.status))) return graph;
  return markPhase(graph, "done", now);
}








export function clearGraphFailure(
  graph: SuperGraph,
  now: string,
): SuperGraph {
  if (graph.phase !== "failed" && !graph.phaseError) return graph;
  return nextGraph(graph, { phase: "running", phaseError: null }, now);
}


export function cascadeReason(fromNodeId: string): string {
  return `Upstream node ${fromNodeId} failed.`;
}






export function requeueFailedNode(
  graph: SuperGraph,
  input: { nodeId: string; spec?: Partial<SuperNode>; now: string },
): SuperGraph {
  const nodes = graph.nodes.map((node) => {
    if (node.id !== input.nodeId || node.status !== "failed") return node;
    return {
      ...node,
      ...(input.spec ?? {}),
      status: "queued" as const,
      childSessionId: null,
      summary: null,
      error: null,
      lastError: node.error ?? node.lastError ?? null,
      messages: 0,
      updatedAt: input.now,
    };
  });
  return nextGraph(graph, { nodes }, input.now);
}






export function reviveFailedNode(
  graph: SuperGraph,
  input: { nodeId: string; spec?: Partial<SuperNode>; now: string },
): SuperGraph {
  const revived = requeueFailedNode(graph, input);
  const cascaded = cascadeReason(input.nodeId);
  const nodes = revived.nodes.map((node) =>
    node.status === "failed" && node.error === cascaded
      ? {
          ...node,
          status: "queued" as const,
          error: null,
          lastError: node.error,
          updatedAt: input.now,
        }
      : node,
  );
  return nextGraph({ ...revived, nodes }, {}, input.now);
}

export function requeueRepeatNode(
  graph: SuperGraph,
  nodeId: string,
  now: string,
): SuperGraph {
  const nodes = graph.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    return {
      ...node,
      status: "queued" as const,
      childSessionId: null,
      lastError: node.summary ?? node.lastError,
      summary: null,
      error: null,
      repeatRound: (node.repeatRound ?? 1) + 1,
      updatedAt: now,
    };
  });
  return nextGraph(graph, { nodes }, now);
}





export function retryNode(
  graph: SuperGraph,
  input: { nodeId: string; reason: string; now: string },
): SuperGraph {
  const nodes = graph.nodes.map((node) => {
    if (node.id !== input.nodeId) return node;
    return {
      ...node,
      status: "queued" as const,
      childSessionId: null,
      summary: null,
      error: null,
      lastError: input.reason,
      retries: (node.retries ?? 0) + 1,
      updatedAt: input.now,
    };
  });
  return nextGraph(graph, { nodes }, input.now);
}
