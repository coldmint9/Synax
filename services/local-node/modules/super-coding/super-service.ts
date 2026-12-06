






import {
  SUPER_MAX_BRIEF_CHARS,
  SUPER_MAX_MESSAGE_CHARS,
  SUPER_MAX_MESSAGES_PER_NODE,
  acquireScopeLocks,
  allocateSuperRunId,
  attachNodesToStages,
  availableSlots,
  createEmptySuperGraph,
  findResumeRecord,
  findSavedTemplate,
  findScopeLockConflict,
  focusSuperRun,
  interpolateMapItem,
  isSuperControllerNode,
  isSuperNodeActive,
  isSuperNodeWaiting,
  isSuperRunOpen,
  mapItemNodeId,
  mergeSuperStages,
  missingRequiredArtifacts,
  pruneScopeLocks,
  publishNodeArtifacts,
  refreshSuperStages,
  shouldRepeatNode,
  snapshotSuperTemplate,
  superConcurrencyLimit,
  superNodeInputHash,
  superNodeKind,
  upsertResumeRecord,
  upsertSavedTemplate,
  type SuperCommandResult,
  type SuperGraph,
  type SuperNode,
  type SuperStage,
  type SuperTaskType,
} from "../../../../packages/contracts/super-coding.js";
import { compileSuperWorkflowScript } from "../../../../packages/contracts/super-workflow-script.js";
import {
  SUPER_VERIFY_NODE_ID,
  appendNodeMessage,
  admitNode,
  clearGraphFailure,
  closeGraph,
  dependenciesOf,
  failGraph,
  finalizeVerifiedRun,
  graphNode,
  graphStall,
  markPhase,
  markUnhandledFailure,
  missedFailure,
  occupyingNodeCount,
  planReadyRound,
  requeueRepeatNode,
  retryNode,
  reviveFailedNode,
  setNodeStatus,
  stallGraph,
  upsertEdge,
  upsertNode,
} from "./super-graph.js";
import { detectToolCallTextArtifact } from "../agent-runtime/tool-call-text.js";


export const SUPER_MAX_SUMMARY_CHARS = 800;


const SUPER_CHILD_STOP_TIMEOUT_MS = 8_000;







export const SUPER_MAX_NODE_RETRIES = 1;

const TRANSIENT_FAILURE = new RegExp(
  [
    "HttpError",
    "error decoding response body",
    "ResponseError",
    "Response ended while in_progress",
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EAI_AGAIN",
    "socket hang up",
    "fetch failed",
    "upstream (?:error|refused|timeout)",
    "\\b429\\b",
    "(?:status|code)[:=\\s]*5\\d\\d\\b",
  ].join("|"),
  "i",
);


export function isTransientProviderFailure(
  text: string | null | undefined,
): boolean {
  return typeof text === "string" && TRANSIENT_FAILURE.test(text);
}


export class SuperGraphConflictError extends Error {
  constructor(
    readonly sessionId: string,
    readonly expectedRev: number,
    readonly actualRev: number | null,
  ) {
    super(
      `Super graph ${sessionId} changed (expected rev ${expectedRev}, found ${actualRev ?? "none"}).`,
    );
    this.name = "SuperGraphConflictError";
  }
}

const MAX_SETTLEMENT_ATTEMPTS = 3;

export interface NewSuperNodeInput {
  id: string;
  title: string;
  taskType: SuperTaskType;
  objective: string;
  deliverable: string;
  acceptance?: string[];
  scope?: string[];
  
  requires?: string[];
  stageId?: string;
  produces?: SuperNode["produces"];
  requiresArtifacts?: string[];
  kind?: SuperNode["kind"];
  map?: SuperNode["map"];
  repeat?: SuperNode["repeat"];
}

export interface SuperService {
  getGraph(sessionId: string, runId?: string): Promise<SuperGraph | null>;
  listRuns(sessionId: string): Promise<SuperGraph[]>;
  plan(input: {
    sessionId: string;
    nodes?: NewSuperNodeInput[];
    
    newRun?: boolean;
    title?: string;
    runId?: string;
    stages?: Array<Pick<SuperStage, "id" | "title" | "nodeIds">>;
    fromTemplate?: string;
    script?: string;
  }): Promise<SuperCommandResult>;
  saveTemplate(input: {
    sessionId: string;
    runId?: string;
    title: string;
    templateId?: string;
  }): Promise<SuperCommandResult>;
  start(input: {
    sessionId: string;
    nodeId: string;
    runId?: string;
  }): Promise<SuperCommandResult>;
  
  advance(sessionId: string, runId?: string): Promise<SuperCommandResult>;
  message(input: {
    sessionId: string;
    nodeId: string;
    from: "main" | "user" | "child";
    text: string;
    runId?: string;
  }): Promise<SuperCommandResult>;
  close(input: {
    sessionId: string;
    runId?: string;
    saveAs?: string;
  }): Promise<SuperCommandResult>;
  stop(input: { sessionId: string; runId?: string }): Promise<SuperCommandResult>;
  
  clear(input: { sessionId: string; runId?: string }): Promise<SuperCommandResult>;
  onChildSettled(input: {
    parentSessionId: string;
    childSessionId: string;
    status: string;
    summary?: string | null;
  }): Promise<void>;
}





export type SuperChildLiveness = "healthy" | "stale" | "waiting" | "completed";


export interface SuperChildState {
  
  status: string;
  summary?: string | null;
  
  settledStatus?: string | null;
  
  liveness?: SuperChildLiveness;
}

export type SuperServiceDeps = {
  readGraph(sessionId: string): Promise<SuperGraph | null>;
  
  readGraphs?(sessionId: string): Promise<SuperGraph[]>;
  
  writeGraph(graph: SuperGraph, expectedRev: number): Promise<void>;
  
  clearGraph(sessionId: string): Promise<void>;
  
  clearRun?(sessionId: string, runId: string): Promise<void>;
  publish(kind: "snapshot" | "nodes" | "cleared", graph: SuperGraph): void;
  startChild(input: {
    parentSessionId: string;
    node: SuperNode;
    brief: string;
  }): Promise<{ childSessionId: string }>;
  deliverToChild(input: {
    childSessionId: string;
    text: string;
    from: "main" | "user" | "child";
  }): Promise<"queued" | "delivered">;
  stopChild(childSessionId: string, reason: string): Promise<void>;
  
  wakeParent?(input: {
    parentSessionId: string;
    childSessionId: string;
    status: string;
    summary?: string | null;
    runId?: string;
  }): Promise<void>;
  



  readChildSession?(childSessionId: string): SuperChildState | null;
  




  refreshChildSession?(childSessionId: string): Promise<void>;
  modelFor(taskType: SuperTaskType): string;
  effortFor(): "high" | "xhigh" | "max";
  



  limits?(): { maxNodes: number; maxConcurrent: number };
  now(): string;
};

const terminalChildStatuses = new Set([
  "failed",
  "cancelled",
  "interrupted",
  "timeout",
  
  "blocked",
]);

function truncate(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) : text;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}






function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`did not confirm within ${ms}ms`)),
      ms,
    );
    (timer as { unref?: () => void }).unref?.();
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function unique(values: readonly string[] | undefined): string[] {
  return [...new Set(values ?? [])];
}


function isSettledChildStatus(status: string | null | undefined): boolean {
  return status === "completed" || terminalChildStatuses.has(status ?? "");
}












export function awaitingParentClose(graph: SuperGraph): boolean {
  if (graph.phase !== "running" || graph.verifyNodeId) return false;
  
  
  if (graph.phaseError) return false;
  return !graph.nodes.some((node) => isSuperNodeActive(node.status));
}


function settledChildStatus(child: SuperChildState): string {
  if (isSettledChildStatus(child.status)) return child.status;
  return isSettledChildStatus(child.settledStatus)
    ? child.settledStatus!
    : child.status;
}

function childLiveness(child: SuperChildState): SuperChildLiveness {
  if (child.liveness) return child.liveness;
  return isSettledChildStatus(child.status) ? "completed" : "healthy";
}


interface DivergedNode {
  node: SuperNode;
  
  status: SuperNode["status"];
  summary: string | null;
  error: string | null;
  
  failure: string | null;
}










function divergedNodes(
  graph: SuperGraph,
  readChild: (childSessionId: string) => SuperChildState | null,
): DivergedNode[] {
  const diverged: DivergedNode[] = [];
  for (const node of graph.nodes) {
    const childSessionId = node.childSessionId;
    if (!childSessionId) continue;
    if (node.status !== "running" && !isSuperNodeWaiting(node.status)) continue;
    const child = readChild(childSessionId);
    
    if (!child) continue;
    const liveness = childLiveness(child);
    if (liveness === "healthy") continue;
    const endedAs = settledChildStatus(child);
    if (isSuperNodeWaiting(endedAs)) {
      if (node.status !== endedAs)
        diverged.push({
          node,
          status: endedAs,
          summary: child.summary ?? null,
          error: null,
          failure: null,
        });
      continue;
    }
    
    if (liveness === "waiting") continue;
    if (endedAs === "completed") {
      
      diverged.push({
        node,
        status: "completed",
        summary: child.summary ?? null,
        error: null,
        failure: null,
      });
      continue;
    }
    if (endedAs === "interrupted" || endedAs === "cancelled") {
      
      
      diverged.push({
        node,
        status: "cancelled",
        summary: null,
        error: `Child session ended as ${endedAs}.`,
        failure: null,
      });
      continue;
    }
    const reason =
      liveness === "stale"
        ? `Child session ${childSessionId} stopped reporting progress and no supervisor is left to settle it.`
        : `Child session ended as ${endedAs}.`;
    diverged.push({
      node,
      status: "failed",
      summary: null,
      error: reason,
      failure: `Node ${node.id} failed: ${reason}`,
    });
  }
  return diverged;
}





function liveChildSessions(
  graph: SuperGraph,
): Array<SuperNode & { childSessionId: string }> {
  return graph.nodes.filter(
    (node): node is SuperNode & { childSessionId: string } =>
      Boolean(node.childSessionId) &&
      (node.status === "running" || isSuperNodeWaiting(node.status)),
  );
}








function createSessionQueue() {
  const tails = new Map<string, Promise<unknown>>();
  return function serialize<T>(
    sessionId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const previous = tails.get(sessionId) ?? Promise.resolve();
    const next = previous.then(task, task);
    const tail = next.catch(() => undefined);
    tails.set(sessionId, tail);
    void tail.then(() => {
      if (tails.get(sessionId) === tail) tails.delete(sessionId);
    });
    return next;
  };
}






export function buildNodeBrief(graph: SuperGraph, node: SuperNode): string {
  const upstream = dependenciesOf(graph, node.id)
    .map((id) => graphNode(graph, id))
    .filter((entry): entry is SuperNode => Boolean(entry?.summary))
    .slice(0, 2)
    .map((entry) => `- ${entry.id}: ${entry.summary}`);
  const sections = [
    `Objective: ${node.objective}`,
    `Deliverable: ${node.deliverable}`,
    node.acceptance.length
      ? `Acceptance:\n${node.acceptance.map((item) => `- ${item}`).join("\n")}`
      : "",
    node.scope.length
      ? `Write scope:\n${node.scope.map((item) => `- ${item}`).join("\n")}`
      : "",
    upstream.length ? `Upstream summaries:\n${upstream.join("\n")}` : "",
  ].filter(Boolean);
  return truncate(sections.join("\n\n"), SUPER_MAX_BRIEF_CHARS);
}


function createVerifyNode(
  deps: SuperServiceDeps,
  graph: SuperGraph,
  now: string,
): SuperNode {
  const finished = graph.nodes.filter(
    (node) => node.status === "completed" || node.status === "failed",
  ).length;
  return {
    id: graph.verifyNodeId ?? SUPER_VERIFY_NODE_ID,
    title: "Final verification",
    taskType: "verify",
    objective: `Verify the delivered work of the super graph in session ${graph.sessionId} (${finished} finished nodes).`,
    deliverable:
      "A verification verdict that states what was checked, the evidence used and any remaining gap.",
    acceptance: [
      "Check the delivered result against each archived node's acceptance criteria.",
      "Report failures with the exact evidence instead of a general impression.",
    ],
    scope: [],
    status: "queued",
    depth: 0,
    model: deps.modelFor("verify"),
    effort: deps.effortFor(),
    childSessionId: null,
    messages: 0,
    summary: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
}

function candidateNode(input: {
  node: NewSuperNodeInput;
  depth: number;
  deps: SuperServiceDeps;
  now: string;
}): SuperNode {
  const { node, depth, deps, now } = input;
  return {
    id: node.id,
    title: node.title,
    taskType: node.taskType,
    objective: node.objective,
    deliverable: node.deliverable,
    acceptance: [...(node.acceptance ?? [])],
    scope: [...(node.scope ?? [])],
    status: "queued",
    depth,
    model: deps.modelFor(node.taskType),
    effort: deps.effortFor(),
    childSessionId: null,
    messages: 0,
    summary: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    ...(node.stageId ? { stageId: node.stageId } : {}),
    ...(node.produces?.length ? { produces: node.produces.map((item) => ({ ...item })) } : {}),
    ...(node.requiresArtifacts?.length
      ? { requiresArtifacts: [...node.requiresArtifacts] }
      : {}),
    ...(node.kind ? { kind: node.kind } : {}),
    ...(node.map ? { map: { ...node.map, items: [...node.map.items] } } : {}),
    ...(node.repeat ? { repeat: { ...node.repeat } } : {}),
  };
}


const MAX_MAP_ITEMS = 20;

function applyMapParentSettlement(
  graph: SuperGraph,
  child: SuperNode,
  now: string,
): SuperGraph {
  const parentId = child.mapParentId;
  if (!parentId) return graph;
  const parent = graphNode(graph, parentId);
  if (!parent || !isSuperNodeActive(parent.status)) return graph;
  const items: SuperNode[] = [];
  for (const id of parent.mapItemIds ?? []) {
    const item = graphNode(graph, id);
    if (!item) return graph;
    items.push(item);
  }
  if (items.some((item) => item.status === "failed"))
    return setNodeStatus(
      graph,
      parentId,
      { status: "failed", error: `A mapped item of ${parentId} failed.` },
      now,
    );
  if (items.some((item) => item.status === "cancelled"))
    return setNodeStatus(
      graph,
      parentId,
      { status: "cancelled", error: `A mapped item of ${parentId} was cancelled.` },
      now,
    );
  if (!items.every((item) => item.status === "completed")) return graph;
  let next = setNodeStatus(
    graph,
    parentId,
    {
      status: "completed",
      summary: `Completed ${items.length} mapped items.`,
    },
    now,
  );
  const settled = graphNode(next, parentId);
  if (settled) next = publishNodeArtifacts(next, settled, now);
  return next;
}

function expandMapNodes(input: {
  graph: SuperGraph;
  node: SuperNode;
  deps: SuperServiceDeps;
  now: string;
}): SuperCommandResult {
  const items =
    input.node.map?.items.map((item) => item.trim()).filter(Boolean) ?? [];
  if (!items.length)
    return {
      ok: false,
      code: "INVALID_MAP",
      message: `Map ${input.node.id} has no items to expand.`,
      graph: input.graph,
    };
  if (items.length > MAX_MAP_ITEMS)
    return {
      ok: false,
      code: "INVALID_MAP",
      message: `Map ${input.node.id} may expand at most ${MAX_MAP_ITEMS} items.`,
      graph: input.graph,
    };
  let graph = input.graph;
  const itemIds = [...(input.node.mapItemIds ?? [])];
  const requires = dependenciesOf(graph, input.node.id);
  if (!itemIds.length) {
    if (availableSlots(graph) < items.length)
      return {
        ok: false,
        code: "BUDGET",
        message: `Map ${input.node.id} needs ${items.length} item slots, but only ${availableSlots(graph)} remain.`,
        graph,
      };
    const spec = input.node.map;
    if (!spec)
      return {
        ok: false,
        code: "INVALID_MAP",
        message: `Map ${input.node.id} has no items to expand.`,
        graph,
      };
    for (const [index, item] of items.entries()) {
      const id = mapItemNodeId(input.node.id, index);
      itemIds.push(id);
      const child = candidateNode({
        node: {
          id,
          title: interpolateMapItem(spec.title ?? `${input.node.title}: {{item}}`, item),
          taskType: spec.taskType ?? input.node.taskType,
          objective: interpolateMapItem(spec.objective ?? input.node.objective, item),
          deliverable: interpolateMapItem(
            spec.deliverable ?? input.node.deliverable,
            item,
          ),
          acceptance: input.node.acceptance,
          scope: (spec.scope ?? input.node.scope).map((path) =>
            interpolateMapItem(path, item),
          ),
          produces: spec.produces,
        },
        depth: input.node.depth,
        deps: input.deps,
        now: input.now,
      });
      child.mapParentId = input.node.id;
      const admission = admitNode(graph, child, requires);
      if (!admission.ok)
        return {
          ok: false,
          code: admission.code,
          message: `${admission.message} ${admission.action}`,
          graph,
        };
      graph = upsertNode(graph, child, input.now);
      for (const required of requires)
        graph = upsertEdge(
          graph,
          {
            id: `dep:${required}->${id}`,
            from: required,
            to: id,
            kind: "dependency",
            count: 1,
          },
          input.now,
        );
    }
  }
  graph = setNodeStatus(
    graph,
    input.node.id,
    { status: "running", childSessionId: null, kind: "map", mapItemIds: itemIds },
    input.now,
  );
  graph = markPhase(graph, "running", input.now);
  return { ok: true, graph };
}

function recordCompletedResume(
  graph: SuperGraph,
  node: SuperNode,
  now: string,
): SuperGraph {
  const settled = graphNode(graph, node.id);
  if (!settled || settled.status !== "completed") return graph;
  return {
    ...graph,
    resumeCache: upsertResumeRecord(graph.resumeCache, {
      nodeId: settled.id,
      inputHash: superNodeInputHash(settled, dependenciesOf(graph, settled.id)),
      summary: settled.summary,
      artifacts: (graph.artifacts ?? []).filter((item) => item.nodeId === settled.id),
      completedAt: now,
    }),
    updatedAt: now,
  };
}

function slugTemplateId(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || "template";
}

function withSavedTemplate(
  graph: SuperGraph,
  title: string,
  templateId: string,
  now: string,
): SuperGraph {
  return {
    ...graph,
    savedTemplates: upsertSavedTemplate(
      graph.savedTemplates,
      snapshotSuperTemplate(graph, { id: templateId, title, now }),
    ),
    updatedAt: now,
  };
}

export function createSuperService(deps: SuperServiceDeps): SuperService {
  async function listStored(sessionId: string): Promise<SuperGraph[]> {
    const all = deps.readGraphs ? await deps.readGraphs(sessionId) : [];
    if (all.length > 0) return all;
    const one = await deps.readGraph(sessionId);
    return one ? [one] : [];
  }

  function focusOf(
    sessionId: string,
    runs: SuperGraph[],
    runId?: string,
  ): SuperGraph | null {
    return focusSuperRun(
      { sessionId, rev: 0, runs, updatedAt: deps.now() },
      runId,
    );
  }

  async function readAllLive(
    sessionId: string,
    options: { resume: boolean },
  ): Promise<SuperGraph[]> {
    const stored = await listStored(sessionId);
    const repaired: SuperGraph[] = [];
    for (const graph of stored) {
      let next = await repairDivergedNodes(graph, options);
      
      
      
      
      
      const stall = options.resume ? missedFailure(next) : null;
      if (stall) {
        const failed = stallGraph(next, {
          reason: stall.reason,
          now: deps.now(),
        });
        const written = await commit(failed, next.rev, "nodes");
        
        
        if (!written.ok) {
          repaired.push(next);
          continue;
        }
        next = written.graph ?? failed;
        const childSessionId = graphNode(
          next,
          stall.failedNodeId,
        )?.childSessionId;
        if (childSessionId) {
          try {
            await deps.wakeParent?.({
              parentSessionId: sessionId,
              runId: next.id,
              childSessionId,
              status: "failed",
              summary: stall.reason,
            });
          } catch {
          }
        }
      }
      
      
      
      
      
      const delivered = options.resume ? finalizeVerifiedRun(next, deps.now()) : next;
      if (delivered !== next) {
        const written = await commit(delivered, next.rev, "nodes");
        if (written.ok) next = written.graph ?? delivered;
      }
      repaired.push(next);
    }
    return repaired;
  }

  
  async function load(
    sessionId: string,
    runId?: string,
  ): Promise<{ graph: SuperGraph; expectedRev: number }> {
    const stored = await readLive(sessionId, { resume: false }, runId);
    return stored
      ? { graph: stored, expectedRev: stored.rev }
      : {
          graph: createEmptySuperGraph({
            sessionId,
            now: deps.now(),
            ...deps.limits?.(),
          }),
          expectedRev: -1,
        };
  }

  function missingRun(runId: string): SuperCommandResult {
    return {
      ok: false,
      code: "RUN_NOT_FOUND",
      message: `No super run ${runId} exists in this session.`,
    };
  }

  async function commit(
    graph: SuperGraph,
    expectedRev: number,
    kind: "snapshot" | "nodes",
  ): Promise<SuperCommandResult> {
    const prepared = refreshSuperStages(
      pruneScopeLocks(graph, graph.updatedAt),
      graph.updatedAt,
    );
    try {
      await deps.writeGraph(prepared, expectedRev);
    } catch (error) {
      const conflict = error instanceof SuperGraphConflictError;
      return {
        ok: false,
        code: conflict ? "REV_CONFLICT" : "WRITE_FAILED",
        message: conflict
          ? `The super graph changed while writing (${errorMessage(error)}); re-read the snapshot and retry.`
          : `Could not write the super graph: ${errorMessage(error)}`,
      };
    }
    deps.publish(kind, prepared);
    return { ok: true, graph: prepared };
  }

  function missingGraph(): SuperCommandResult {
    return {
      ok: false,
      code: "NO_GRAPH",
      message: "This session has no super graph; plan nodes first.",
    };
  }

  














  async function repairDivergedNodes(
    stored: SuperGraph,
    options: { resume: boolean },
  ): Promise<SuperGraph> {
    const readChild = deps.readChildSession;
    
    if (!readChild || stored.phase !== "running") return stored;
    let diverged = divergedNodes(stored, readChild);
    if (!diverged.length) return stored;
    
    const suspects = diverged.filter(
      (entry) => entry.failure && entry.node.childSessionId,
    );
    if (suspects.length && deps.refreshChildSession) {
      const unreadable = new Set<string>();
      for (const childSessionId of new Set(
        suspects.map((entry) => entry.node.childSessionId!),
      ))
        try {
          await deps.refreshChildSession(childSessionId);
        } catch {
          unreadable.add(childSessionId);
        }
      diverged = divergedNodes(stored, readChild).filter(
        (entry) =>
          !(
            entry.failure &&
            entry.node.childSessionId &&
            unreadable.has(entry.node.childSessionId)
          ),
      );
      if (!diverged.length) return stored;
    }
    const now = deps.now();
    let graph = stored;
    let failure: { childSessionId: string; reason: string } | null = null;
    for (const entry of diverged) {
      graph = setNodeStatus(
        graph,
        entry.node.id,
        { status: entry.status, summary: entry.summary, error: entry.error },
        now,
      );
      if (!entry.failure) {
        if (entry.status === "cancelled" && isSuperRunOpen(graph.phase))
          graph = markPhase(graph, "stopped", now);
        if (
          entry.status === "completed" &&
          graph.phase !== "failed" &&
          graph.verifyNodeId === entry.node.id
        )
          graph = markPhase(graph, "done", now);
        continue;
      }
      graph = failGraph(graph, {
        fromNodeId: entry.node.id,
        reason: entry.failure,
        now,
      });
      failure ??= {
        childSessionId: entry.node.childSessionId ?? "",
        reason: entry.failure,
      };
    }
    const written = await commit(graph, stored.rev, "nodes");
    
    if (!written.ok || !written.graph) return stored;
    let repaired = written.graph;
    if (failure) {
      
      try {
        await deps.wakeParent?.({
          parentSessionId: repaired.sessionId,
          runId: repaired.id,
          childSessionId: failure.childSessionId,
          status: "failed",
          summary: failure.reason,
        });
      } catch {
      }
    }
    
    if (options.resume && repaired.phase === "running") {
      try {
        const advanced = await raw.advance(repaired.sessionId, repaired.id);
        if (advanced.graph) repaired = advanced.graph;
      } catch {
      }
    }
    
    
    if (!failure && options.resume && (repaired.phase === "done" || awaitingParentClose(repaired))) {
      const settled = diverged.find(
        (entry) =>
          entry.status === "completed" &&
          entry.node.childSessionId &&
          (repaired.phase !== "done" || entry.node.id === repaired.verifyNodeId),
      );
      if (settled?.node.childSessionId) {
        try {
          await deps.wakeParent?.({
            parentSessionId: repaired.sessionId,
            runId: repaired.id,
            childSessionId: settled.node.childSessionId,
            status: "completed",
            summary: settled.summary,
          });
        } catch {
        }
      }
    }
    return repaired;
  }

  
  async function readLive(
    sessionId: string,
    options: { resume: boolean },
    runId?: string,
  ): Promise<SuperGraph | null> {
    return focusOf(sessionId, await readAllLive(sessionId, options), runId);
  }

  async function resolveRun(
    sessionId: string,
    runId?: string,
    nodeId?: string,
  ): Promise<SuperGraph | null> {
    const all = await readAllLive(sessionId, { resume: false });
    if (runId) return all.find((run) => run.id === runId) ?? null;
    if (nodeId) {
      const byNode = all.find((run) =>
        run.nodes.some((node) => node.id === nodeId),
      );
      if (byNode) return byNode;
    }
    return focusOf(sessionId, all);
  }

  const raw: SuperService = {
    async getGraph(sessionId, runId) {
      return readLive(sessionId, { resume: true }, runId);
    },

    async listRuns(sessionId) {
      return readAllLive(sessionId, { resume: true });
    },

    async plan({ sessionId, nodes, newRun, title, runId, stages, fromTemplate, script }) {
      if (newRun && runId)
        return {
          ok: false,
          code: "INVALID_PLAN",
          message: "Pass newRun or runId, not both.",
        };
      const existing = await readAllLive(sessionId, { resume: false });
      let plannedNodes = [...(nodes ?? [])];
      let plannedStages = stages;
      if (fromTemplate) {
        const template = findSavedTemplate(existing, fromTemplate);
        if (!template)
          return {
            ok: false,
            code: "TEMPLATE_NOT_FOUND",
            message: `No saved template ${fromTemplate} exists in this session.`,
          };
        plannedNodes = [
          ...template.nodes.map((node) => ({
            id: node.id,
            title: node.title,
            taskType: node.taskType,
            objective: node.objective,
            deliverable: node.deliverable,
            acceptance: node.acceptance,
            scope: node.scope,
            requires: node.requires,
            stageId: node.stageId,
            produces: node.produces,
            requiresArtifacts: node.requiresArtifacts,
            kind: node.kind,
            map: node.map,
            repeat: node.repeat,
          })),
          ...plannedNodes,
        ];
        if (!plannedStages?.length && template.stages?.length)
          plannedStages = template.stages;
        if (title === undefined && template.title) title = template.title;
      }
      if (script) {
        const compiled = compileSuperWorkflowScript(script);
        if (!compiled.ok)
          return {
            ok: false,
            code: compiled.code,
            message: compiled.message,
          };
        plannedNodes = [...compiled.nodes, ...plannedNodes];
        if (!plannedStages?.length && compiled.stages?.length)
          plannedStages = compiled.stages;
        if (title === undefined && compiled.title) title = compiled.title;
      }
      const planTitle = title;
      if (!plannedNodes.length)
        return {
          ok: false,
          code: "INVALID_PLAN",
          message: "Plan at least one node, or pass fromTemplate or script.",
        };
      let stored: SuperGraph;
      let expectedRev: number;
      if (runId) {
        const found = existing.find((run) => run.id === runId);
        if (!found) return missingRun(runId);
        stored = found;
        expectedRev = found.rev;
      } else if (newRun) {
        stored = createEmptySuperGraph({
          sessionId,
          now: deps.now(),
          ...deps.limits?.(),
          id: allocateSuperRunId(
            sessionId,
            existing.map((run) => run.id),
          ),
          title: planTitle,
        });
        expectedRev = -1;
      } else {
        const loaded = await load(sessionId);
        stored = loaded.graph;
        expectedRev = loaded.expectedRev;
        if (planTitle && expectedRev === -1 && !stored.title)
          stored = { ...stored, title: planTitle };
      }
      if (stored.phase === "stopped" || stored.phase === "done")
        return {
          ok: false,
          code: "GRAPH_TERMINAL",
          message: `The super graph is ${stored.phase}; plan a new graph instead of adding nodes to it.`,
          graph: stored,
        };
      let graph = stored;
      let changed = false;
      
      const rejectAndWrite = async (
        rejection: SuperCommandResult,
        prefix: SuperGraph,
      ): Promise<SuperCommandResult> => {
        if (!changed) return rejection;
        const written = await commit(prefix, expectedRev, "nodes");
        if (written.ok) {
          try {
            const advanced = await raw.advance(sessionId, prefix.id);
            if (advanced.graph) return { ...rejection, graph: advanced.graph };
          } catch {
          }
        }
        return { ...rejection, graph: written.graph ?? prefix };
      };
      for (const input of plannedNodes) {
        const requires = unique(input.requires);
        const depths = requires.map((id) => graphNode(graph, id)?.depth ?? 0);
        const depth = requires.length ? 1 + Math.max(...depths) : 0;
        const now = deps.now();
        const existing = graphNode(graph, input.id);
        
        if (existing?.status === "failed") {
          const pending = dependenciesOf(graph, input.id).filter(
            (id) => graphNode(graph, id)?.status !== "completed",
          );
          if (pending.length)
            return await rejectAndWrite(
              {
                ok: false,
                code: "DEPS_PENDING",
                message: `Reviving ${input.id} needs its prerequisites completed first: ${pending.join(", ")}.`,
                graph,
              },
              graph,
            );
          graph = reviveFailedNode(graph, {
            nodeId: input.id,
            spec: {
              title: input.title,
              taskType: input.taskType,
              objective: input.objective,
              deliverable: input.deliverable,
              acceptance: [...(input.acceptance ?? [])],
              scope: [...(input.scope ?? [])],
              model: deps.modelFor(input.taskType),
              effort: deps.effortFor(),
              ...(input.stageId ? { stageId: input.stageId } : {}),
              ...(input.produces?.length
                ? { produces: input.produces.map((item) => ({ ...item })) }
                : {}),
              ...(input.requiresArtifacts?.length
                ? { requiresArtifacts: [...input.requiresArtifacts] }
                : {}),
            },
            now,
          });
          changed = true;
          continue;
        }
        const node = candidateNode({ node: input, depth, deps, now });
        const admission = admitNode(graph, node, requires);
        if (!admission.ok) {
          return await rejectAndWrite(
            {
              ok: false,
              code: admission.code,
              message: `${admission.message} ${admission.action}`,
              graph,
            },
            graph,
          );
        }
        graph = upsertNode(graph, node, now);
        for (const id of requires)
          graph = upsertEdge(
            graph,
            {
              id: `dep:${id}->${node.id}`,
              from: id,
              to: node.id,
              kind: "dependency",
              count: 1,
            },
            now,
          );
        changed = true;
      }
      if (plannedStages?.length) {
        graph = mergeSuperStages(graph, plannedStages, deps.now());
        changed = true;
      }
      graph = attachNodesToStages(graph, deps.now());
      if (!changed) return { ok: true, graph };
      
      
      
      if (graph.phase === "failed" || graph.phaseError)
        graph = clearGraphFailure(graph, deps.now());
      
      const written = await commit(graph, expectedRev, "snapshot");
      if (!written.ok) return written;
      try {
        const advanced = await raw.advance(sessionId, graph.id);
        return advanced.graph ? { ok: true, graph: advanced.graph } : written;
      } catch {
        return written;
      }
    },

    async start({ sessionId, nodeId, runId }) {
      const stored = await resolveRun(sessionId, runId, nodeId);
      if (!stored) return runId ? missingRun(runId) : missingGraph();
      if (
        stored.phase === "stopped" ||
        stored.phase === "done" ||
        stored.phase === "failed"
      )
        return {
          ok: false,
          code: "GRAPH_TERMINAL",
          message: `The super graph is ${stored.phase}; no new child may start.`,
        };
      const node = graphNode(stored, nodeId);
      if (!node)
        return {
          ok: false,
          code: "NODE_NOT_FOUND",
          message: `Node ${nodeId} is not in this graph.`,
        };
      if (node.status !== "queued")
        return {
          ok: false,
          code: "NOT_QUEUED",
          message: `Node ${nodeId} is ${node.status}; only queued nodes start.`,
        };
      const pending = dependenciesOf(stored, nodeId).filter(
        (id) => graphNode(stored, id)?.status !== "completed",
      );
      if (pending.length)
        return {
          ok: false,
          code: "DEPS_PENDING",
          message: `Wait for ${pending.join(", ")} to complete before starting ${nodeId}.`,
        };
      const concurrency = superConcurrencyLimit(stored);
      if (occupyingNodeCount(stored) >= concurrency)
        return {
          ok: false,
          code: "CONCURRENCY_LIMIT",
          message: `All ${concurrency} concurrent slots are running; wait for a node to finish.`,
        };
      const missingArtifacts = missingRequiredArtifacts(stored, node);
      if (missingArtifacts.length)
        return {
          ok: false,
          code: "ARTIFACTS_PENDING",
          message: `Wait for artifacts ${missingArtifacts.join(", ")} before starting ${nodeId}.`,
          graph: stored,
        };
      const lockConflict = findScopeLockConflict(stored.locks, node.scope, node.id);
      if (lockConflict)
        return {
          ok: false,
          code: "SCOPE_LOCKED",
          message: `Scope ${lockConflict.path} is held by ${lockConflict.nodeId}; ${nodeId} waits.`,
          graph: stored,
        };

      if (isSuperControllerNode(node) && superNodeKind(node) !== "map") {
        const now = deps.now();
        let graph = setNodeStatus(
          stored,
          nodeId,
          {
            status: "completed",
            summary: superNodeKind(node) === "gate" ? "Gate passed." : "Joined.",
          },
          now,
        );
        const settled = graphNode(graph, nodeId);
        if (settled) graph = publishNodeArtifacts(graph, settled, now);
        graph = markPhase(graph, "running", now);
        return await commit(graph, stored.rev, "nodes");
      }

      if (superNodeKind(node) === "map") {
        const expanded = expandMapNodes({
          graph: stored,
          node,
          deps,
          now: deps.now(),
        });
        if (!expanded.ok || !expanded.graph) return expanded;
        return await commit(expanded.graph, stored.rev, "nodes");
      }

      const inputHash = superNodeInputHash(node, dependenciesOf(stored, nodeId));
      const resumeHit = findResumeRecord(
        (await listStored(sessionId)).flatMap((run) => run.resumeCache ?? []),
        nodeId,
        inputHash,
      );
      if (resumeHit) {
        const now = deps.now();
        let graph = setNodeStatus(
          stored,
          nodeId,
          { status: "completed", summary: resumeHit.summary, childSessionId: null },
          now,
        );
        const have = new Set((graph.artifacts ?? []).map((item) => item.id));
        const added = resumeHit.artifacts.filter((item) => !have.has(item.id));
        if (added.length)
          graph = {
            ...graph,
            artifacts: [...(graph.artifacts ?? []), ...added],
            updatedAt: now,
          };
        graph = markPhase(graph, "running", now);
        
        
        graph = finalizeVerifiedRun(graph, now);
        return await commit(graph, stored.rev, "nodes");
      }

      
      
      
      const startModel = deps.modelFor(node.taskType);

      let childSessionId: string;
      try {
        const started = await deps.startChild({
          parentSessionId: sessionId,
          node: { ...node, model: startModel },
          brief: buildNodeBrief(stored, node),
        });
        childSessionId = started.childSessionId;
      } catch (error) {
        const reason = truncate(errorMessage(error), SUPER_MAX_SUMMARY_CHARS);
        const now = deps.now();
        const failed = markUnhandledFailure(
          setNodeStatus(stored, nodeId, { status: "failed", error: reason }, now),
          `Node ${nodeId} failed to start: ${reason}`,
          now,
        );
        let failureGraph: SuperGraph | undefined;
        try {
          await deps.writeGraph(failed, stored.rev);
          deps.publish("nodes", failed);
          failureGraph = failed;
        } catch {
        }
        return {
          ok: false,
          code: "START_FAILED",
          message: errorMessage(error),
          ...(failureGraph ? { graph: failureGraph } : {}),
        };
      }

      const now = deps.now();
      let graph = setNodeStatus(
        stored,
        nodeId,
        { status: "running", childSessionId, model: startModel },
        now,
      );
      graph = markPhase(graph, "running", now);
      const running = graphNode(graph, nodeId);
      if (running) graph = acquireScopeLocks(graph, running, now);
      const written = await commit(graph, stored.rev, "nodes");
      if (!written.ok) {
        
        try {
          await deps.stopChild(
            childSessionId,
            `Super node ${nodeId} start was not committed (${written.code}).`,
          );
        } catch (error) {
          return {
            ...written,
            message: `${written.message} Cleanup of child ${childSessionId} failed: ${errorMessage(error)}`,
          };
        }
      }
      return written;
    },

    async message({ sessionId, nodeId, from, text, runId }) {
      const stored = await resolveRun(sessionId, runId, nodeId);
      if (!stored) return runId ? missingRun(runId) : missingGraph();
      if (stored.phase === "failed")
        return {
          ok: false,
          code: "GRAPH_TERMINAL",
          message: `The super graph failed (${stored.phaseError ?? "a node failed"}); plan a new graph instead.`,
        };
      const node = graphNode(stored, nodeId);
      if (!node)
        return {
          ok: false,
          code: "NODE_NOT_FOUND",
          message: `Node ${nodeId} is not in this graph.`,
        };
      if (node.status === "archived")
        return {
          ok: false,
          code: "ARCHIVED",
          message: `Node ${nodeId} is archived; plan a new node instead.`,
        };
      
      if (node.status === "failed")
        return {
          ok: false,
          code: "NODE_FAILED",
          message: `Node ${nodeId} failed (${node.error ?? "no reason recorded"}); plan a replacement node instead of messaging it.`,
        };
      if (!node.childSessionId)
        return {
          ok: false,
          code: "NOT_STARTED",
          message: `Node ${nodeId} has no child session yet; start it first.`,
        };
      if (node.status !== "running")
        return {
          ok: false,
          code: "NODE_NOT_RUNNING",
          message: `Node ${nodeId} is ${node.status}. Only a running node can receive an instruction.`,
        };
      const body = truncate(text.trim(), SUPER_MAX_MESSAGE_CHARS);
      if (!body)
        return {
          ok: false,
          code: "EMPTY_MESSAGE",
          message: "Send a non-empty message.",
        };
      if (node.messageLog?.some((item) => item.from === from && item.text === body))
        return { ok: true, graph: stored };
      if (node.messages >= SUPER_MAX_MESSAGES_PER_NODE)
        return {
          ok: false,
          code: "MESSAGE_LIMIT",
          message: `Node ${nodeId} already received ${node.messages} messages (limit ${SUPER_MAX_MESSAGES_PER_NODE}).`,
        };
      let delivery: "queued" | "delivered";
      try {
        delivery = await deps.deliverToChild({
          childSessionId: node.childSessionId,
          text: body,
          from,
        });
      } catch (error) {
        return {
          ok: false,
          code: "MESSAGE_REJECTED",
          message: `Delivery to ${nodeId} was rejected: ${errorMessage(error)}`,
        };
      }
      const now = deps.now();
      
      const graph = appendNodeMessage(
        stored,
        nodeId,
        { from, text: body, at: now, delivery },
        now,
      );
      return commit(graph, stored.rev, "nodes");
    },

    async close({ sessionId, runId, saveAs }) {
      const stored = await resolveRun(sessionId, runId);
      if (!stored) return runId ? missingRun(runId) : missingGraph();
      
      if (
        stored.phase === "stopped" ||
        stored.phase === "done" ||
        stored.phase === "failed"
      )
        return { ok: true, graph: stored };
      const pending = stored.nodes.filter(
        (node) => node.id !== stored.verifyNodeId && isSuperNodeActive(node.status),
      );
      if (pending.length) {
        return {
          ok: false,
          code: "WORK_PENDING",
          message: `Cannot close the super graph while work is still active: ${pending
            .map((node) => `${node.id} (${node.status})`)
            .join(", ")}.`,
          graph: stored,
        };
      }
      const now = deps.now();
      let graph = closeGraph(stored, {
        now,
        verifyNode: createVerifyNode(deps, stored, now),
      });
      if (saveAs)
        graph = withSavedTemplate(graph, saveAs, slugTemplateId(saveAs), now);
      const closed = await commit(graph, stored.rev, "snapshot");
      if (!closed.ok) return closed;
      try {
        const advanced = await raw.advance(sessionId, graph.id);
        return advanced.graph ? { ok: true, graph: advanced.graph } : closed;
      } catch {
        return closed;
      }
    },

    async saveTemplate({ sessionId, runId, title, templateId }) {
      const stored = await resolveRun(sessionId, runId);
      if (!stored) return runId ? missingRun(runId) : missingGraph();
      const now = deps.now();
      const graph = withSavedTemplate(
        stored,
        title,
        templateId ?? slugTemplateId(title),
        now,
      );
      return commit(graph, stored.rev, "snapshot");
    },

    async stop({ sessionId, runId }) {
      const all = await listStored(sessionId);
      const stored = runId
        ? all.find((run) => run.id === runId) ?? null
        : focusOf(sessionId, all);
      if (!stored) return runId ? missingRun(runId) : missingGraph();
      const live = liveChildSessions(stored);
      const unconfirmed: string[] = [];
      
      
      await Promise.all(
        live.map(async (node) => {
          try {
            await withTimeout(
              deps.stopChild(
                node.childSessionId,
                "Super graph stopped by the user.",
              ),
              SUPER_CHILD_STOP_TIMEOUT_MS,
            );
          } catch (error) {
            unconfirmed.push(`${node.id} (${errorMessage(error)})`);
          }
        }),
      );
      const now = deps.now();
      let graph = stored;
      
      
      
      for (const node of stored.nodes) {
        if (!isSuperNodeActive(node.status)) continue;
        graph = setNodeStatus(
          graph,
          node.id,
          { status: "failed", error: "Stopped by the user." },
          now,
        );
      }
      
      
      if (isSuperRunOpen(stored.phase)) graph = markPhase(graph, "stopped", now);
      const written =
        graph === stored
          ? { ok: true as const, graph: stored }
          : await commit(graph, stored.rev, "snapshot");
      if (!written.ok) return written;
      return unconfirmed.length
        ? {
            ...written,
            message: `The graph is stopped, but these child sessions did not confirm in time: ${unconfirmed.join("; ")}.`,
          }
        : written;
    },

    async clear({ sessionId, runId }) {
      const all = await listStored(sessionId);
      const targets = runId
        ? all.filter((run) => run.id === runId)
        : all;
      
      if (runId && targets.length === 0) return { ok: true };
      if (!runId && targets.length === 0) return { ok: true };
      
      for (const stored of targets) {
        for (const node of liveChildSessions(stored)) {
          try {
            await deps.stopChild(
              node.childSessionId,
              "Super graph cleared by the user.",
            );
          } catch {
          }
        }
      }
      try {
        if (runId) {
          if (deps.clearRun) await deps.clearRun(sessionId, runId);
          else if (all.length <= 1) await deps.clearGraph(sessionId);
          else
            return {
              ok: false,
              code: "CLEAR_RUN_UNSUPPORTED",
              message: "This runtime cannot delete one run while others remain.",
            };
        } else {
          await deps.clearGraph(sessionId);
        }
      } catch (error) {
        return {
          ok: false,
          code: "WRITE_FAILED",
          message: `Could not clear the super graph: ${errorMessage(error)}`,
        };
      }
      
      for (const stored of targets) deps.publish("cleared", stored);
      return { ok: true };
    },

    async onChildSettled({
      parentSessionId,
      childSessionId,
      status,
      summary,
    }) {
      
      const artifact =
        status === "completed"
          ? detectToolCallTextArtifact(summary)
          : null;
      
      
      const cancelled = status === "interrupted" || status === "cancelled";
      const failed =
        !cancelled && (terminalChildStatuses.has(status) || Boolean(artifact));
      const nextStatus = artifact
        ? "failed"
        : status === "completed"
          ? "completed"
          : isSuperNodeWaiting(status)
            ? status
            : cancelled
              ? "cancelled"
              : failed
                ? "failed"
                : null;
      if (!nextStatus) return;
      for (let attempt = 0; attempt < MAX_SETTLEMENT_ATTEMPTS; attempt += 1) {
        const stored = (await listStored(parentSessionId)).find((run) =>
          run.nodes.some((entry) => entry.childSessionId === childSessionId),
        );
        if (!stored) return;
        
        
        
        if (
          stored.phase === "done" ||
          (stored.phase === "stopped" && !cancelled)
        )
          return;
        const node = stored.nodes.find(
          (entry) => entry.childSessionId === childSessionId,
        );
        if (!node || !isSuperNodeActive(node.status)) return;
        const now = deps.now();
        const failureReason = artifact
          ? `Child answered with a tool-call text artifact (${artifact.marker}); nothing was executed.`
          : failed
            ? `Child session ended as ${status}.`
            : null;
        
        const evidence = `${summary ?? ""}\n${failureReason ?? ""}`.trim();
        const retrying =
          nextStatus === "failed" &&
          !artifact &&
          (node.retries ?? 0) < SUPER_MAX_NODE_RETRIES &&
          isTransientProviderFailure(evidence);
        let graph = retrying
          ? retryNode(stored, {
              nodeId: node.id,
              reason: truncate(evidence, SUPER_MAX_SUMMARY_CHARS),
              now,
            })
          : setNodeStatus(
              stored,
              node.id,
              {
                status: nextStatus,
                summary:
                  !artifact && !cancelled && summary
                    ? truncate(summary, SUPER_MAX_SUMMARY_CHARS)
                    : null,
                error: cancelled
                  ? (summary?.trim() || `Child session ended as ${status}.`)
                  : failureReason,
              },
              now,
            );
        
        if (
          nextStatus === "completed" &&
          graph.verifyNodeId === node.id &&
          graph.phase !== "failed"
        )
          graph = markPhase(graph, "done", now);
        
        if (nextStatus === "cancelled" && isSuperRunOpen(graph.phase))
          graph = markPhase(graph, "stopped", now);
        
        if (!retrying && nextStatus === "failed")
          graph = failGraph(graph, {
            fromNodeId: node.id,
            reason: `Node ${node.id} failed: ${failureReason ?? "no reason recorded"}`,
            now,
          });
        if (!retrying && nextStatus === "completed") {
          const settled = graphNode(graph, node.id);
          if (settled) graph = publishNodeArtifacts(graph, settled, now);
          const published = graphNode(graph, node.id);
          if (published && shouldRepeatNode(graph, published))
            graph = requeueRepeatNode(graph, published.id, now);
          else if (published) {
            graph = applyMapParentSettlement(graph, published, now);
            graph = recordCompletedResume(graph, published, now);
            if (published.mapParentId) {
              const parent = graphNode(graph, published.mapParentId);
              if (parent?.status === "completed")
                graph = recordCompletedResume(graph, parent, now);
            }
          }
        }
        if (!retrying && nextStatus === "failed") {
          const failedNode = graphNode(graph, node.id) ?? node;
          graph = applyMapParentSettlement(graph, failedNode, now);
        }
        if (!retrying && nextStatus === "cancelled") {
          const cancelledNode = graphNode(graph, node.id) ?? node;
          graph = applyMapParentSettlement(graph, cancelledNode, now);
        }
        const written = await commit(graph, stored.rev, "nodes");
        if (!written.ok) {
          if (written.code === "REV_CONFLICT" && attempt + 1 < MAX_SETTLEMENT_ATTEMPTS)
            continue;
          
          throw new Error(written.message);
        }
        
        if (isSuperNodeWaiting(nextStatus)) return;
        
        if (retrying) {
          let advanced: SuperGraph | null = null;
          try {
            advanced = (await raw.advance(parentSessionId, stored.id)).graph ?? null;
          } catch {
          }
          const latest =
            advanced ??
            ((await listStored(parentSessionId)).find((run) => run.id === stored.id) ??
              null);
          const retried = latest?.nodes.find((entry) => entry.id === node.id);
          
          if (latest && retried?.status === "failed") {
            const ended = failGraph(latest, {
              fromNodeId: node.id,
              reason: `Node ${node.id} failed: ${retried.error ?? failureReason ?? "the retry could not start"}`,
              now: deps.now(),
            });
            const writtenRetry = await commit(ended, latest.rev, "nodes");
            if (writtenRetry.ok) {
              try {
                await deps.wakeParent?.({
                  parentSessionId,
                  runId: ended.id,
                  childSessionId,
                  status: "failed",
                  summary: retried.error ?? failureReason ?? null,
                });
              } catch {
              }
            }
          }
          return;
        }
        
        if (graph.phase !== "failed") {
          
          try {
            await raw.advance(parentSessionId, stored.id);
          } catch {
          }
        }
        const latest =
          ((await listStored(parentSessionId)).find((run) => run.id === stored.id) ??
            graph);
        const terminalFailure = nextStatus === "failed" && stored.phase !== "failed";
        const needsClose = nextStatus === "completed" && awaitingParentClose(latest);
        const verified = nextStatus === "completed" && latest.phase === "done" && latest.verifyNodeId === node.id;
        if (terminalFailure || needsClose || verified) {
          try {
            await deps.wakeParent?.({
              parentSessionId,
              runId: latest.id,
              childSessionId,
              status: nextStatus,
              summary: summary ?? null,
            });
          } catch {
          }
        }
        return;
      }
    },

    async advance(sessionId, runId) {
      const advanceOne = async (targetId: string): Promise<SuperCommandResult> => {
        
        if (!(await readLive(sessionId, { resume: false }, targetId)))
          return missingRun(targetId);
        let failure: SuperCommandResult | null = null;
        
        const attempted = new Set<string>();
        
        
        const artifactsMissing = new Set<string>();
        for (;;) {
          const stored = (await listStored(sessionId)).find(
            (run) => run.id === targetId,
          );
          if (!stored) return missingRun(targetId);
          if (
            stored.phase === "stopped" ||
            stored.phase === "done" ||
            stored.phase === "failed"
          )
            return { ok: true, graph: stored };
          
          const round = planReadyRound(stored);
          const batch = round.ready.filter((node) => !attempted.has(node.id));
          if (batch.length === 0) {
            
            
            
            
            
            const stall =
              failure ||
              round.blocked.length > 0 ||
              artifactsMissing.size > 0 ||
              stored.phaseError
                ? graphStall(stored)
                : null;
            if (!stall) {
              
              
              
              const delivered = finalizeVerifiedRun(stored, deps.now());
              if (delivered !== stored) {
                const written = await commit(delivered, stored.rev, "nodes");
                if (written.ok) {
                  const settledGraph = written.graph ?? delivered;
                  return failure
                    ? { ...failure, graph: settledGraph }
                    : { ok: true, graph: settledGraph };
                }
              }
              return failure
                ? { ...failure, graph: stored }
                : { ok: true, graph: stored };
            }
            const stalled = stallGraph(stored, {
              reason: stall.reason,
              now: deps.now(),
            });
            const written = await commit(stalled, stored.rev, "nodes");
            if (!written.ok) return { ...written, graph: stored };
            const graph = written.graph ?? stalled;
            const reportedChild = stall.failedNodeId
              ? graphNode(stored, stall.failedNodeId)?.childSessionId
              : stored.nodes.find((node) => node.childSessionId)?.childSessionId;
            if (reportedChild) {
              try {
                await deps.wakeParent?.({
                  parentSessionId: sessionId,
                  runId: graph.id,
                  childSessionId: reportedChild,
                  status: "failed",
                  summary: stall.reason,
                });
              } catch {
              }
            }
            return {
              ok: false,
              code: "GRAPH_STALLED",
              message: stall.reason,
              graph,
            };
          }
          for (const candidate of batch) {
            attempted.add(candidate.id);
            const started = await raw.start({
              sessionId,
              nodeId: candidate.id,
              runId: targetId,
            });
            if (started.ok) continue;
            if (started.code === "ARTIFACTS_PENDING") {
              artifactsMissing.add(candidate.id);
              continue;
            }
            if (started.code === "SCOPE_LOCKED") continue;
            if (!started.graph) return started;
            failure = failure ?? started;
          }
        }
      };
      if (runId) return advanceOne(runId);
      const all = await readAllLive(sessionId, { resume: false });
      const focus = focusOf(sessionId, all);
      if (!focus) return missingGraph();
      const open = all.filter((run) => isSuperRunOpen(run.phase));
      if (!open.length) return { ok: true, graph: focus };
      let last: SuperCommandResult | null = null;
      for (const graph of open) {
        last = await advanceOne(graph.id);
        if (last && !last.ok && !last.graph) return last;
      }
      return last ?? { ok: true, graph: focus };
    },
  };

  
  const serialize = createSessionQueue();
  return {
    getGraph: (sessionId, runId) =>
      serialize(sessionId, () => raw.getGraph(sessionId, runId)),
    listRuns: (sessionId) => serialize(sessionId, () => raw.listRuns(sessionId)),
    plan: (input) => serialize(input.sessionId, () => raw.plan(input)),
    start: (input) => serialize(input.sessionId, () => raw.start(input)),
    advance: (sessionId, runId) =>
      serialize(sessionId, () => raw.advance(sessionId, runId)),
    message: (input) => serialize(input.sessionId, () => raw.message(input)),
    close: (input) => serialize(input.sessionId, () => raw.close(input)),
    saveTemplate: (input) =>
      serialize(input.sessionId, () => raw.saveTemplate(input)),
    stop: (input) => serialize(input.sessionId, () => raw.stop(input)),
    clear: (input) => serialize(input.sessionId, () => raw.clear(input)),
    onChildSettled: (input) =>
      serialize(input.parentSessionId, () => raw.onChildSettled(input)),
  };
}
