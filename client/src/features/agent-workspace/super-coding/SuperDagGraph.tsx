import type { SuperGraph, SuperNode } from "../../../../../packages/contracts/super-coding";
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  NODE_STATUS_LABEL,
  edgePath,
  layoutGraph,
  nodeAriaLabel,
} from "./superGraphModel";

interface Props {
  graph: SuperGraph;
  onOpenNode: (node: SuperNode) => void;
}


const STATUS_CLASS: Record<SuperNode["status"], string> = {
  queued: "border-border bg-card text-muted-foreground",
  running: "border-success/60 bg-success/10",
  waiting_input: "border-warning/60 bg-warning/10",
  waiting_permission: "border-warning/60 bg-warning/10",
  paused: "border-dashed border-border bg-card",
  completed: "border-success/35 bg-card",
  failed: "border-danger/50 bg-danger/10",
  cancelled: "border-dashed border-border bg-muted/40 text-muted-foreground",
  archived: "border-dashed border-border bg-muted/40 opacity-60",
};






export function SuperDagGraph({ graph, onOpenNode }: Props) {
  const { placed, width, height } = layoutGraph(graph);
  const positions = new Map(placed.map((item) => [item.node.id, item]));

  return (
    <div
      className="super-dag-graph relative overflow-auto"
      role="img"
      aria-label={`编排图，共 ${placed.length} 个节点，${graph.edges.length} 条边`}
    >
      <div style={{ width, height, position: "relative" }}>
        <svg
          aria-hidden="true"
          width={width}
          height={height}
          style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        >
          {graph.edges.map((edge) => {
            const from = positions.get(edge.from);
            const to = positions.get(edge.to);
            if (!from || !to) return null;
            return (
              <path
                key={edge.id}
                d={edgePath(from, to)}
                fill="none"
                stroke={
                  edge.kind === "message"
                    ? "var(--super-dag-edge-message)"
                    : "var(--super-dag-edge)"
                }
                strokeWidth={edge.kind === "message" ? 1.3 : 1.1}
                strokeDasharray={edge.kind === "message" ? "4 3" : undefined}
              />
            );
          })}
        </svg>
        {placed.map(({ node, x, y }) => {
          const openable = Boolean(node.childSessionId);
          return (
            <button
              key={node.id}
              type="button"
              onClick={() => onOpenNode(node)}
              disabled={!openable}
              title={
                openable
                  ? `打开「${node.title}」的子代理对话`
                  : "节点尚未启动，暂无子代理对话"
              }
              aria-label={
                openable
                  ? `${nodeAriaLabel(node)}，打开子代理对话`
                  : `${nodeAriaLabel(node)}，尚未启动`
              }
              className={`absolute flex flex-col gap-1 overflow-hidden rounded-lg border px-2 py-1.5 text-left ${STATUS_CLASS[node.status]} ${openable ? "hover:ring-2 hover:ring-success/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" : "cursor-default"}`}
              style={{ left: x, top: y, width: NODE_WIDTH, height: NODE_HEIGHT }}
            >
              <span className="truncate text-[11.5px] font-semibold">{node.title}</span>
              <span className="flex items-center gap-1.5 truncate text-[10px] text-muted-foreground">
                <span>{NODE_STATUS_LABEL[node.status]}</span>
                <span>· {node.taskType}</span>
                {node.messages > 0 && <span>· {node.messages}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
