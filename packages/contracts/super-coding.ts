







export const SUPER_MODE = "super" as const;
export const SUPER_CONTINUATION_PREFIX = "[Super internal continuation]";


export const SUPER_DEFAULT_MAX_NODES = 20;
export const SUPER_MIN_MAX_NODES = 4;










export const SUPER_MIN_CONCURRENT = 1;
export const SUPER_DEFAULT_MAX_CONCURRENT = 12;

export const SUPER_MAX_MESSAGES_PER_NODE = 6;
export const SUPER_MAX_MESSAGE_CHARS = 1500;
export const SUPER_MAX_BRIEF_CHARS = 4000;

export const SUPER_MAX_REPEAT_ROUNDS = 20;

export const SUPER_TASK_TYPES = [
  "explore",
  "design",
  "implement",
  "review",
  "verify",
  "docs",
] as const;
export type SuperTaskType = (typeof SUPER_TASK_TYPES)[number];

export const SUPER_MODEL_TAGS = [
  "deep-reasoning",
  "fast-edit",
  "long-context",
  "tool-use",
  "cheap",
  "vision",
] as const;
export type SuperModelTag = (typeof SUPER_MODEL_TAGS)[number];







export type SuperPhase =
  | "planning"
  | "running"
  | "done"
  | "stopped"
  | "failed";

export type SuperNodeStatus =
  | "queued"
  | "running"
  | "waiting_input"
  | "waiting_permission"
  | "completed"
  | "failed"
  | "cancelled"
  | "archived";

export type SuperEdgeKind = "dependency" | "message";

export interface SuperNodeMessage {
  from: "main" | "user" | "child";
  text: string;
  at: string;
  delivery: "delivered" | "queued";
}

export interface SuperNode {
  id: string;
  title: string;
  taskType: SuperTaskType;
  objective: string;
  deliverable: string;
  acceptance: string[];
  
  scope: string[];
  status: SuperNodeStatus;
  depth: number;
  
  model: string;
  effort: "high" | "xhigh" | "max";
  childSessionId: string | null;
  
  messages: number;
  
  retries?: number;
  
  lastError?: string | null;
  
  messageLog?: SuperNodeMessage[];
  
  stageId?: string;
  
  produces?: SuperArtifactSpec[];
  
  requiresArtifacts?: string[];
  
  kind?: SuperNodeKind;
  map?: SuperMapSpec;
  
  mapParentId?: string;
  
  mapItemIds?: string[];
  repeat?: SuperRepeatSpec;
  
  repeatRound?: number;
  summary: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SuperArtifactKind =
  | "summary"
  | "diff"
  | "file"
  | "finding"
  | "plan"
  | "other";

export interface SuperArtifactSpec {
  id: string;
  kind: SuperArtifactKind;
  title: string;
  
  ref?: string;
}

export interface SuperArtifact extends SuperArtifactSpec {
  nodeId: string;
  createdAt: string;
}

export type SuperStageStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export interface SuperStage {
  id: string;
  title: string;
  nodeIds: string[];
  status: SuperStageStatus;
}

export interface SuperScopeLock {
  path: string;
  nodeId: string;
  childSessionId: string | null;
  acquiredAt: string;
}

export type SuperNodeKind = "task" | "map" | "join" | "gate" | "repeat";

export interface SuperMapSpec {
  items: string[];
  title?: string;
  objective?: string;
  deliverable?: string;
  taskType?: SuperTaskType;
  scope?: string[];
  produces?: SuperArtifactSpec[];
}

export interface SuperRepeatSpec {
  maxRounds: number;
  untilArtifact?: string;
}

export function superNodeKind(
  node: Pick<SuperNode, "kind" | "map">,
): SuperNodeKind {
  if (node.kind) return node.kind;
  if (node.map) return "map";
  return "task";
}

export function isSuperControllerNode(
  node: Pick<SuperNode, "kind" | "map">,
): boolean {
  const kind = superNodeKind(node);
  return kind === "map" || kind === "join" || kind === "gate";
}

export function interpolateMapItem(template: string, item: string): string {
  
  
  return template.split("{{item}}").join(item);
}

export function mapItemNodeId(mapId: string, index: number): string {
  return `${mapId}__item_${index + 1}`;
}

export function shouldRepeatNode(graph: SuperGraph, node: SuperNode): boolean {
  const spec = node.repeat;
  if (!spec) return false;
  const round = node.repeatRound ?? 1;
  if (round >= spec.maxRounds) return false;
  if (!spec.untilArtifact) return false;
  return missingRequiredArtifacts(graph, {
    requiresArtifacts: [spec.untilArtifact],
  }).length > 0;
}

export interface SuperEdge {
  id: string;
  from: string;
  to: string;
  kind: SuperEdgeKind;
  count: number;
}

export interface SuperGraph {
  id: string;
  sessionId: string;
  
  title?: string;
  
  rev: number;
  phase: SuperPhase;
  
  phaseError?: string | null;
  maxNodes: number;
  maxConcurrent: number;
  nodes: SuperNode[];
  edges: SuperEdge[];
  
  stages?: SuperStage[];
  
  artifacts?: SuperArtifact[];
  
  locks?: SuperScopeLock[];
  
  resumeCache?: SuperResumeRecord[];
  
  savedTemplates?: SuperWorkflowTemplate[];
  
  verifyNodeId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SuperModelOption {
  id: string;
  label: string;
  enabled: boolean;
  tags: SuperModelTag[];
  
  effort?: "high" | "xhigh" | "max";
}

export interface SuperModelRoute {
  taskTypes: SuperTaskType[];
  model: string;
}

export interface SuperCodingConfig {
  models: SuperModelOption[];
  
  routes: SuperModelRoute[];
  defaultModel: string;
  maxNodes: number;
  maxConcurrent: number;
}


export type SuperModelSource = "route" | "default" | "inherit";

export interface SuperModelDecision {
  
  model: string;
  source: SuperModelSource;
}

export type SuperCommand =
  | { kind: "node.message"; nodeId: string; text: string; runId?: string }
  | { kind: "graph.close"; runId?: string }
  | { kind: "graph.stop"; runId?: string }
  
  | { kind: "graph.clear"; runId?: string };

export interface SuperCommandResult {
  ok: boolean;
  code?: string;
  message?: string;
  graph?: SuperGraph;
}

export interface SuperSnapshotResponse {
  graph: SuperGraph | null;
  
  runs?: SuperGraph[];
}

export interface SuperChannelResponse {
  items: SuperNodeMessage[];
}

export const SUPER_EVENT_TYPES = [
  "super.snapshot",
  "super.nodes",
  "super.msg",
  "super.cleared",
] as const;
export type SuperEventType = (typeof SUPER_EVENT_TYPES)[number];

export const SUPER_DEFAULT_CONFIG: SuperCodingConfig = {
  models: [],
  routes: [],
  defaultModel: "",
  maxNodes: SUPER_DEFAULT_MAX_NODES,
  maxConcurrent: SUPER_DEFAULT_MAX_CONCURRENT,
};

export function isSuperNodeActive(status: SuperNodeStatus): boolean {
  return (
    status !== "completed" &&
    status !== "failed" &&
    status !== "cancelled" &&
    status !== "archived"
  );
}


export function isSuperNodeWaiting(
  status: string,
): status is "waiting_input" | "waiting_permission" {
  return (
    status === "waiting_input" ||
    status === "waiting_permission"
  );
}









export function poolModelCandidates(
  config: Pick<SuperCodingConfig, "models" | "defaultModel">,
): string[] {
  const ordered = [
    config.defaultModel,
    ...config.models
      .filter((model) => model.enabled !== false)
      .map((model) => model.id),
  ];
  return [...new Set(ordered.map((value) => value.trim()).filter(Boolean))];
}










export function resolveSuperModel(
  config: Pick<SuperCodingConfig, "models" | "routes" | "defaultModel">,
  taskType: SuperTaskType,
): SuperModelDecision {
  const routable = new Set(
    config.models
      .filter((model) => model.enabled !== false)
      .map((model) => model.id.trim()),
  );
  const route = config.routes.find(
    (entry) => entry.taskTypes.includes(taskType) && routable.has(entry.model.trim()),
  );
  if (route?.model) return { model: route.model, source: "route" };
  if (config.defaultModel && routable.has(config.defaultModel.trim()))
    return { model: config.defaultModel, source: "default" };
  return { model: "", source: "inherit" };
}









export function budgetedNodes(graph: Pick<SuperGraph, "nodes">): SuperNode[] {
  return graph.nodes.filter(
    (node) => node.status !== "archived" && node.status !== "failed",
  );
}

export function liveNodeCount(graph: Pick<SuperGraph, "nodes">): number {
  return budgetedNodes(graph).length;
}


export function admitLimit(graph: Pick<SuperGraph, "maxNodes">): number {
  return Math.max(0, graph.maxNodes - 1);
}

export function hasCapacityForNode(graph: Pick<SuperGraph, "nodes" | "maxNodes">): boolean {
  return liveNodeCount(graph) < admitLimit(graph);
}

export function availableSlots(graph: Pick<SuperGraph, "nodes" | "maxNodes">): number {
  return Math.max(0, admitLimit(graph) - liveNodeCount(graph));
}










export function normalizeSuperConcurrency(value: number): number {
  const whole = Number.isFinite(value)
    ? Math.trunc(value)
    : SUPER_DEFAULT_MAX_CONCURRENT;
  return Math.max(SUPER_MIN_CONCURRENT, whole);
}






export function superConcurrencyLimit(
  graph: Pick<SuperGraph, "maxConcurrent">,
): number {
  return normalizeSuperConcurrency(graph.maxConcurrent);
}

export function createEmptySuperGraph(input: {
  sessionId: string;
  now: string;
  maxNodes?: number;
  maxConcurrent?: number;
  id?: string;
  title?: string;
}): SuperGraph {
  const maxNodes = input.maxNodes ?? SUPER_DEFAULT_MAX_NODES;
  
  const maxConcurrent = Math.min(
    normalizeSuperConcurrency(
      input.maxConcurrent ?? SUPER_DEFAULT_MAX_CONCURRENT,
    ),
    Math.max(SUPER_MIN_CONCURRENT, maxNodes),
  );
  return {
    id: input.id ?? `super:${input.sessionId}`,
    sessionId: input.sessionId,
    ...(input.title ? { title: input.title } : {}),
    rev: 0,
    phase: "planning",
    maxNodes,
    maxConcurrent,
    nodes: [],
    edges: [],
    verifyNodeId: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}


export function isSuperRunOpen(phase: SuperPhase): boolean {
  return phase === "planning" || phase === "running";
}


export interface SuperWorkspace {
  sessionId: string;
  
  rev: number;
  runs: SuperGraph[];
  updatedAt: string;
}

export type SuperMetadataView = {
  superWorkspace?: SuperWorkspace | null;
  superGraph?: SuperGraph | null;
};

export function createEmptySuperWorkspace(input: {
  sessionId: string;
  now: string;
}): SuperWorkspace {
  return {
    sessionId: input.sessionId,
    rev: 0,
    runs: [],
    updatedAt: input.now,
  };
}


export function allocateSuperRunId(
  sessionId: string,
  existingIds: readonly string[],
): string {
  const base = `super:${sessionId}`;
  if (!existingIds.includes(base)) return base;
  for (let n = 2; ; n += 1) {
    const id = `${base}:${n}`;
    if (!existingIds.includes(id)) return id;
  }
}

/** Retired paused nodes are stopped work, including graphs saved before the migration. */
function normalizeStoredGraph(graph: SuperGraph): SuperGraph {
  if (!graph.nodes.some((node) => String(node.status) === "paused")) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map((node) => String(node.status) === "paused"
      ? { ...node, status: "cancelled" }
      : node),
  };
}





export function workspaceFromMetadata(
  sessionId: string,
  metadata: SuperMetadataView | null | undefined,
  now: string,
): SuperWorkspace {
  const stored = metadata?.superWorkspace;
  if (stored && Array.isArray(stored.runs)) {
    return {
      sessionId: stored.sessionId || sessionId,
      rev: stored.rev ?? 0,
      runs: stored.runs.map(normalizeStoredGraph),
      updatedAt: stored.updatedAt || now,
    };
  }
  const graph = metadata?.superGraph ?? null;
  if (graph) {
    return {
      sessionId,
      rev: graph.rev ?? 0,
      runs: [normalizeStoredGraph(graph)],
      updatedAt: graph.updatedAt || now,
    };
  }
  return createEmptySuperWorkspace({ sessionId, now });
}

export function openSuperRuns(metadata: SuperMetadataView | null | undefined): SuperGraph[] {
  return workspaceFromMetadata("", metadata, "").runs.filter(
    (run) => isSuperRunOpen(run.phase) && run.nodes.length > 0,
  );
}


export function focusSuperRun(
  workspace: SuperWorkspace,
  runId?: string,
): SuperGraph | null {
  if (runId)
    return workspace.runs.find((run) => run.id === runId) ?? null;
  const open = workspace.runs.filter((run) => isSuperRunOpen(run.phase));
  const pool = open.length > 0 ? open : workspace.runs;
  if (pool.length === 0) return null;
  return [...pool].sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
    return a.id < b.id ? 1 : -1;
  })[0] ?? null;
}

export function upsertSuperRun(
  workspace: SuperWorkspace,
  graph: SuperGraph,
  now: string,
): SuperWorkspace {
  const index = workspace.runs.findIndex((run) => run.id === graph.id);
  const runs =
    index >= 0
      ? workspace.runs.map((run, entry) => (entry === index ? graph : run))
      : [...workspace.runs, graph];
  return {
    ...workspace,
    rev: workspace.rev + 1,
    runs,
    updatedAt: now,
  };
}

export function removeSuperRun(
  workspace: SuperWorkspace,
  runId: string,
  now: string,
): SuperWorkspace {
  return {
    ...workspace,
    rev: workspace.rev + 1,
    runs: workspace.runs.filter((run) => run.id !== runId),
    updatedAt: now,
  };
}

export function findSuperRunByChild(
  workspace: SuperWorkspace,
  childSessionId: string,
): SuperGraph | null {
  return (
    workspace.runs.find((run) =>
      run.nodes.some((node) => node.childSessionId === childSessionId),
    ) ?? null
  );
}

export function superRunProgress(
  graph: Pick<SuperGraph, "nodes">,
): { running: number; done: number; total: number } {
  const visible = graph.nodes.filter((node) => node.status !== "archived");
  return {
    running: visible.filter(
      (node) => node.status === "running" || isSuperNodeWaiting(node.status),
    ).length,
    done: visible.filter(
      (node) =>
        node.status === "completed" ||
        node.status === "failed" ||
        node.status === "cancelled",
    ).length,
    total: visible.length,
  };
}


export function workspaceHasPlannedNodes(
  metadata: SuperMetadataView | null | undefined,
): boolean {
  const workspace = metadata
    ? workspaceFromMetadata("", metadata, "")
    : null;
  if (workspace?.runs.some((run) => run.nodes.length > 0)) return true;
  return Boolean(metadata?.superGraph && metadata.superGraph.nodes.length > 0);
}


export function normalizeSuperScopePath(path: string): string {
  
  
  return path.trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/+$/, "");
}

export function scopePathsConflict(left: string, right: string): boolean {
  if (left === "*" || right === "*") return true;
  const a = normalizeSuperScopePath(left);
  const b = normalizeSuperScopePath(right);
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function lockScopePaths(scope: string[]): string[] {
  return [...new Set(scope.map(normalizeSuperScopePath).filter(Boolean))];
}

export function findScopeLockConflict(
  locks: SuperScopeLock[] | undefined,
  scope: string[],
  nodeId: string,
): SuperScopeLock | null {
  const wanted = lockScopePaths(scope);
  for (const path of wanted) {
    for (const lock of locks ?? []) {
      if (lock.nodeId === nodeId) continue;
      if (scopePathsConflict(path, lock.path)) return lock;
    }
  }
  return null;
}

export function acquireScopeLocks(
  graph: SuperGraph,
  node: Pick<SuperNode, "id" | "scope" | "childSessionId">,
  now: string,
): SuperGraph {
  const locks = [...(graph.locks ?? [])].filter((lock) => lock.nodeId !== node.id);
  for (const path of lockScopePaths(node.scope)) {
    locks.push({
      path,
      nodeId: node.id,
      childSessionId: node.childSessionId,
      acquiredAt: now,
    });
  }
  return { ...graph, locks, updatedAt: now };
}

export function pruneScopeLocks(graph: SuperGraph, now: string): SuperGraph {
  const holders = new Set(
    graph.nodes
      .filter(
        (node) => node.status === "running" || isSuperNodeWaiting(node.status),
      )
      .map((node) => node.id),
  );
  const locks = (graph.locks ?? []).filter((lock) => holders.has(lock.nodeId));
  if (locks.length === (graph.locks ?? []).length) return graph;
  return { ...graph, locks, updatedAt: now };
}

export function missingRequiredArtifacts(
  graph: SuperGraph,
  node: Pick<SuperNode, "requiresArtifacts">,
): string[] {
  const required = node.requiresArtifacts ?? [];
  if (!required.length) return [];
  const have = new Set((graph.artifacts ?? []).map((item) => item.id));
  return required.filter((id) => !have.has(id));
}

export function publishNodeArtifacts(
  graph: SuperGraph,
  node: SuperNode,
  now: string,
): SuperGraph {
  const existing = new Set((graph.artifacts ?? []).map((item) => item.id));
  const added: SuperArtifact[] = [];
  const specs = node.produces?.length
    ? node.produces
    : node.summary
      ? [
          {
            id: `artifact:${node.id}:summary`,
            kind: "summary" as const,
            title: `${node.title} summary`,
            ref: node.summary,
          },
        ]
      : [];
  for (const spec of specs) {
    if (existing.has(spec.id)) continue;
    existing.add(spec.id);
    added.push({
      id: spec.id,
      kind: spec.kind,
      title: spec.title,
      ref: spec.ref ?? node.summary ?? undefined,
      nodeId: node.id,
      createdAt: now,
    });
  }
  if (!added.length) return graph;
  return {
    ...graph,
    artifacts: [...(graph.artifacts ?? []), ...added],
    updatedAt: now,
  };
}

export function deriveSuperStageStatus(
  graph: Pick<SuperGraph, "nodes">,
  stage: Pick<SuperStage, "nodeIds">,
): SuperStageStatus {
  const nodes = stage.nodeIds
    .map((id) => graph.nodes.find((node) => node.id === id))
    .filter((node): node is SuperNode => node !== undefined && node.status !== "archived");
  if (!nodes.length) return "pending";
  if (nodes.some((node) => node.status === "failed")) return "failed";
  
  
  if (nodes.some((node) => node.status === "cancelled")) return "cancelled";
  if (nodes.every((node) => node.status === "completed")) return "completed";
  const started = nodes.some(
    (node) =>
      node.status === "running" ||
      isSuperNodeWaiting(node.status) ||
      node.status === "completed",
  );
  const remaining = nodes.some((node) => node.status === "queued");
  if (started && remaining) return "running";
  if (started) return "running";
  return "pending";
}

export function refreshSuperStages(graph: SuperGraph, now: string): SuperGraph {
  if (!graph.stages?.length) return graph;
  let changed = false;
  const stages = graph.stages.map((stage) => {
    const status = deriveSuperStageStatus(graph, stage);
    if (status === stage.status) return stage;
    changed = true;
    return { ...stage, status };
  });
  if (!changed) return graph;
  return { ...graph, stages, updatedAt: now };
}

export function mergeSuperStages(
  graph: SuperGraph,
  incoming: Array<Pick<SuperStage, "id" | "title" | "nodeIds">>,
  now: string,
): SuperGraph {
  if (!incoming.length) return graph;
  const byId = new Map((graph.stages ?? []).map((stage) => [stage.id, stage]));
  for (const stage of incoming) {
    const nodeIds = [...new Set(stage.nodeIds)];
    byId.set(stage.id, {
      id: stage.id,
      title: stage.title,
      nodeIds,
      status: "pending",
    });
  }
  return refreshSuperStages(
    { ...graph, stages: [...byId.values()], updatedAt: now },
    now,
  );
}

export function attachNodesToStages(graph: SuperGraph, now: string): SuperGraph {
  const withStage = graph.nodes.filter((node) => node.stageId);
  if (!withStage.length && !graph.stages?.length) return graph;
  const stages = [...(graph.stages ?? [])];
  const index = new Map(stages.map((stage, at) => [stage.id, at]));
  for (const node of withStage) {
    const stageId = node.stageId;
    if (!stageId) continue;
    const at = index.get(stageId);
    if (at === undefined) {
      index.set(stageId, stages.length);
      stages.push({
        id: stageId,
        title: stageId,
        nodeIds: [node.id],
        status: "pending",
      });
      continue;
    }
    const stage = stages[at];
    if (stage.nodeIds.includes(node.id)) continue;
    stages[at] = { ...stage, nodeIds: [...stage.nodeIds, node.id] };
  }
  return refreshSuperStages({ ...graph, stages, updatedAt: now }, now);
}


export interface SuperResumeRecord {
  nodeId: string;
  inputHash: string;
  summary: string | null;
  artifacts: SuperArtifact[];
  completedAt: string;
}

export interface SuperWorkflowTemplateNode {
  id: string;
  title: string;
  taskType: SuperTaskType;
  objective: string;
  deliverable: string;
  acceptance: string[];
  scope: string[];
  requires: string[];
  stageId?: string;
  produces?: SuperArtifactSpec[];
  requiresArtifacts?: string[];
  kind?: SuperNodeKind;
  map?: SuperMapSpec;
  repeat?: SuperRepeatSpec;
}

export interface SuperWorkflowTemplate {
  id: string;
  title: string;
  createdAt: string;
  stages?: Array<Pick<SuperStage, "id" | "title" | "nodeIds">>;
  nodes: SuperWorkflowTemplateNode[];
}

export function canonicalSuperNodeInput(
  node: Pick<
    SuperNode,
    | "id"
    | "title"
    | "taskType"
    | "objective"
    | "deliverable"
    | "acceptance"
    | "scope"
    | "kind"
    | "map"
    | "repeat"
    | "produces"
    | "requiresArtifacts"
    | "stageId"
  >,
  requires: string[] = [],
): string {
  return JSON.stringify({
    id: node.id,
    title: node.title,
    taskType: node.taskType,
    objective: node.objective,
    deliverable: node.deliverable,
    acceptance: [...(node.acceptance ?? [])],
    scope: [...(node.scope ?? [])],
    kind: node.kind ?? "task",
    map: node.map ?? null,
    repeat: node.repeat ?? null,
    produces: node.produces ?? [],
    requiresArtifacts: node.requiresArtifacts ?? [],
    stageId: node.stageId ?? null,
    requires: [...requires].sort(),
  });
}

export function hashSuperNodeInput(payload: string): string {
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function superNodeInputHash(
  node: Parameters<typeof canonicalSuperNodeInput>[0],
  requires: string[] = [],
): string {
  return hashSuperNodeInput(canonicalSuperNodeInput(node, requires));
}

export function findResumeRecord(
  cache: SuperResumeRecord[] | undefined,
  nodeId: string,
  inputHash: string,
): SuperResumeRecord | null {
  return (
    cache?.find((entry) => entry.nodeId === nodeId && entry.inputHash === inputHash) ??
    null
  );
}

export function upsertResumeRecord(
  cache: SuperResumeRecord[] | undefined,
  record: SuperResumeRecord,
): SuperResumeRecord[] {
  return [
    ...(cache ?? []).filter(
      (entry) =>
        !(entry.nodeId === record.nodeId && entry.inputHash === record.inputHash),
    ),
    record,
  ];
}

export function upsertSavedTemplate(
  templates: SuperWorkflowTemplate[] | undefined,
  template: SuperWorkflowTemplate,
): SuperWorkflowTemplate[] {
  return [
    ...(templates ?? []).filter((entry) => entry.id !== template.id),
    template,
  ];
}

export function snapshotSuperTemplate(
  graph: SuperGraph,
  input: { id: string; title: string; now: string },
): SuperWorkflowTemplate {
  const requires = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== "dependency") continue;
    const list = requires.get(edge.to);
    if (!list) requires.set(edge.to, [edge.from]);
    else if (!list.includes(edge.from)) list.push(edge.from);
  }
  const nodes: SuperWorkflowTemplateNode[] = graph.nodes
    .filter(
      (node) =>
        node.id !== graph.verifyNodeId && !node.mapParentId,
    )
    .map((node) => ({
      id: node.id,
      title: node.title,
      taskType: node.taskType,
      objective: node.objective,
      deliverable: node.deliverable,
      acceptance: [...node.acceptance],
      scope: [...node.scope],
      requires: [...(requires.get(node.id) ?? [])],
      ...(node.stageId ? { stageId: node.stageId } : {}),
      ...(node.produces?.length ? { produces: node.produces.map((item) => ({ ...item })) } : {}),
      ...(node.requiresArtifacts?.length
        ? { requiresArtifacts: [...node.requiresArtifacts] }
        : {}),
      ...(node.kind ? { kind: node.kind } : {}),
      ...(node.map ? { map: { ...node.map, items: [...node.map.items] } } : {}),
      ...(node.repeat ? { repeat: { ...node.repeat } } : {}),
    }));
  return {
    id: input.id,
    title: input.title,
    createdAt: input.now,
    ...(graph.stages?.length
      ? {
          stages: graph.stages.map((stage) => ({
            id: stage.id,
            title: stage.title,
            nodeIds: [...stage.nodeIds],
          })),
        }
      : {}),
    nodes,
  };
}

export function templateToNodeInputs(
  template: SuperWorkflowTemplate,
): Array<
  SuperWorkflowTemplateNode & { acceptance: string[]; scope: string[]; requires: string[] }
> {
  return template.nodes.map((node) => ({ ...node }));
}

export function findSavedTemplate(
  runs: SuperGraph[],
  templateId: string,
): SuperWorkflowTemplate | null {
  for (const run of [...runs].reverse()) {
    const found = run.savedTemplates?.find(
      (entry) => entry.id === templateId || entry.title === templateId,
    );
    if (found) return found;
  }
  return null;
}
