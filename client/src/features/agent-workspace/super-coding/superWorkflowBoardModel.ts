import {
  deriveSuperStageStatus,
  isSuperRunOpen,
  superRunProgress,
  type SuperGraph,
  type SuperNode,
  type SuperNodeStatus,
  type SuperStageStatus,
} from "../../../../../packages/contracts/super-coding";

export type BoardLocale = "zh" | "en";

export type BoardNodeView = {
  node: SuperNode;
  items: SuperNode[];
};

export type BoardColumn = {
  id: string;
  title: string;
  status?: SuperStageStatus | "queued" | "active" | "done" | "failed" | "cancelled";
  nodes: BoardNodeView[];
};

export function runTitle(run: SuperGraph): string {
  if (run.title?.trim()) return run.title.trim();
  const first = run.nodes.find((node) => node.status !== "archived");
  return first?.title ?? run.id;
}

export function formatElapsed(
  fromIso: string,
  now: number,
  locale: BoardLocale = "zh",
): string {
  const start = Date.parse(fromIso);
  if (!Number.isFinite(start)) return locale === "zh" ? "刚刚" : "just now";
  const ms = Math.max(0, now - start);
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return locale === "zh"
      ? `${hours}小时${minutes}分`
      : `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return locale === "zh"
      ? `${minutes}分${seconds.toString().padStart(2, "0")}秒`
      : `${minutes}m ${seconds.toString().padStart(2, "0")}s`;
  }
  return locale === "zh" ? `${seconds}秒` : `${seconds}s`;
}






export function runHasLiveNodes(run: SuperGraph): boolean {
  return run.nodes.some(
    (node) =>
      node.status === "running" ||
      node.status === "waiting_input" ||
      node.status === "waiting_permission" ||
      node.status === "paused",
  );
}


export function isRunLive(run: SuperGraph): boolean {
  return isSuperRunOpen(run.phase) || runHasLiveNodes(run);
}


export function runCanStop(run: SuperGraph): boolean {
  return isRunLive(run);
}

function resolveStageNodes(
  stage: { nodeIds: string[]; id?: string },
  graph: SuperGraph,
): SuperNode[] {
  if (stage.nodeIds.length)
    return stage.nodeIds
      .map((id) => graph.nodes.find((node) => node.id === id))
      .filter((node): node is SuperNode => Boolean(node));
  if (stage.id)
    return graph.nodes.filter((node) => node.stageId === stage.id);
  return [];
}

export function stageCounts(
  stage: { id: string; nodeIds: string[] },
  graph: SuperGraph,
): { done: number; total: number; running: number } {
  const visible = resolveStageNodes(stage, graph).filter(
    (node) => node.status !== "archived" && !node.mapParentId,
  );
  return {
    done: visible.filter(
      (node) => node.status === "completed" || node.status === "failed",
    ).length,
    running: visible.filter(
      (node) =>
        node.status === "running" ||
        node.status === "waiting_input" ||
        node.status === "waiting_permission" ||
        node.status === "paused",
    ).length,
    total: visible.length,
  };
}

export function nextUpLabel(run: SuperGraph): string | null {
  const pending = run.stages?.find((stage) => stage.status === "pending");
  if (pending) return pending.title;
  const queued = run.nodes.find(
    (node) => node.status === "queued" && !node.mapParentId,
  );
  return queued?.title ?? null;
}

function itemsOf(node: SuperNode, byId: Map<string, SuperNode>): SuperNode[] {
  return (node.mapItemIds ?? [])
    .map((id) => byId.get(id))
    .filter((item): item is SuperNode => Boolean(item));
}

function isTopLevel(node: SuperNode): boolean {
  return !node.mapParentId && node.status !== "archived";
}

const STATUS_COLUMNS: Array<{
  id: "queued" | "active" | "done" | "failed" | "cancelled";
  zh: string;
  en: string;
  match: (status: SuperNodeStatus) => boolean;
}> = [
  { id: "queued", zh: "排队", en: "Queued", match: (status) => status === "queued" },
  {
    id: "active",
    zh: "进行中",
    en: "In play",
    match: (status) =>
      status === "running" ||
      status === "waiting_input" ||
      status === "waiting_permission" ||
      status === "paused",
  },
  { id: "done", zh: "已完成", en: "Done", match: (status) => status === "completed" },
  { id: "failed", zh: "失败", en: "Failed", match: (status) => status === "failed" },
  {
    id: "cancelled",
    zh: "已取消",
    en: "Cancelled",
    match: (status) => status === "cancelled",
  },
];

export function boardColumns(
  graph: SuperGraph,
  locale: BoardLocale = "zh",
): BoardColumn[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const view = (node: SuperNode): BoardNodeView => ({
    node,
    items: itemsOf(node, byId),
  });

  if (graph.stages?.length) {
    const used = new Set<string>();
    const columns = graph.stages.map((stage) => {
      const nodes = resolveStageNodes(stage, graph)
        .filter(isTopLevel)
        .map((node) => {
          used.add(node.id);
          return view(node);
        });
      return {
        id: stage.id,
        title: stage.title,
        status: stage.status,
        nodes,
      };
    });
    const rest = graph.nodes.filter((node) => isTopLevel(node) && !used.has(node.id));
    if (rest.length) {
      columns.push({
        id: "ungrouped",
        title: locale === "zh" ? "其他" : "Other",
        status: deriveSuperStageStatus(graph, {
          nodeIds: rest.map((node) => node.id),
        }),
        nodes: rest.map(view),
      });
    }
    return columns;
  }

  return STATUS_COLUMNS.map((group) => ({
    id: group.id,
    title: locale === "zh" ? group.zh : group.en,
    status: group.id,
    nodes: graph.nodes
      .filter((node) => isTopLevel(node) && group.match(node.status))
      .map(view),
  })).filter((column) => column.nodes.length > 0);
}


export type MatrixCell = {
  id: string;
  status: SuperNodeStatus;
};

export type MatrixRow = {
  id: string;
  title?: string;
  cells: MatrixCell[];
};

function cellsForNode(node: SuperNode, byId: Map<string, SuperNode>): MatrixCell[] {
  const items = itemsOf(node, byId).filter((item) => item.status !== "archived");
  if (items.length) return items.map((item) => ({ id: item.id, status: item.status }));
  return [{ id: node.id, status: node.status }];
}

export function runMatrix(run: SuperGraph): MatrixRow[] {
  const byId = new Map(run.nodes.map((node) => [node.id, node]));
  if (run.stages?.length) {
    return run.stages
      .map((stage) => ({
        id: stage.id,
        title: stage.title,
        cells: resolveStageNodes(stage, run)
          .filter(isTopLevel)
          .flatMap((node) => cellsForNode(node, byId)),
      }))
      .filter((row) => row.cells.length > 0);
  }
  const cells = run.nodes.filter(isTopLevel).flatMap((node) => cellsForNode(node, byId));
  return cells.length ? [{ id: run.id, cells }] : [];
}

export function runHeadline(run: SuperGraph, locale: BoardLocale = "zh"): string {
  const progress = superRunProgress(run);
  const running = progress.running;
  const done = progress.done;
  if (locale === "zh") {
    const parts = [];
    if (running) parts.push(`${running} 个在跑`);
    if (done) parts.push(`${done} 个完成`);
    if (!parts.length) parts.push(`${progress.total} 个节点`);
    return parts.join(" · ");
  }
  const parts = [];
  if (running) parts.push(`${running} running`);
  if (done) parts.push(`${done} done`);
  if (!parts.length) parts.push(`${progress.total} nodes`);
  return parts.join(" · ");
}

export { superRunProgress };
