import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "@/shared/ui/icons";
import { Workflow } from "lucide-react";
import type {
  SuperGraph,
  SuperNode,
} from "../../../../../packages/contracts/super-coding";
import { DialogOverlay } from "../../../shared/ui/DialogOverlay";
import { useDialogFocus } from "../../../shared/ui/directory-picker/useDialogFocus";
import { openWorkspaceSubagent } from "../state/sessionWorkspaceStore";
import { SuperDagGraph } from "./SuperDagGraph";
import {
  PHASE_LABEL,
  STAGE_STATUS_LABEL,
  budgetText,
  concurrencyText,
  graphCounts,
} from "./superGraphModel";
import { useSuperGraph } from "./useSuperGraph";

interface Props {
  sessionId: string | null;
  runId?: string;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function SuperDagCard({
  sessionId,
  runId,
  defaultOpen = false,
  onOpenChange,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [expanded, setExpanded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const bodyId = useId();
  const { graph: focus, runs, error, sendCommand } = useSuperGraph(sessionId);
  const graph = runId
    ? (runs.find((run) => run.id === runId) ?? null)
    : focus;
  const counts = graphCounts(graph);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    onOpenChange?.(next);
  };

  
  const openNode = (node: SuperNode) => {
    if (!sessionId || !node.childSessionId) return;
    
    setExpanded(false);
    openWorkspaceSubagent(sessionId, node.childSessionId, node.title);
  };

  const clearGraph = async () => {
    setConfirmClear(false);
    setClearing(true);
    setNotice(null);
    const result = await sendCommand({
      kind: "graph.clear",
      ...(graph?.id ? { runId: graph.id } : {}),
    });
    setClearing(false);
    if (!result.ok)
      setNotice(result.message ?? result.code ?? "编排数据未能清空");
  };

  
  if (!graph) return null;

  
  if (!open)
    return (
      <button
        type="button"
        onClick={toggle}
        aria-expanded={false}
        aria-controls={bodyId}
        className="super-dag-trigger pointer-events-auto inline-flex min-h-8 min-w-0 max-w-full items-center gap-1.5 rounded-[7px] border border-transparent px-2 py-1 text-left text-xs text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
      >
        <Workflow size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">编排 · {counts.live} 节点 · {PHASE_LABEL[graph.phase]}</span>
        <ChevronRight size={13} className="shrink-0" aria-hidden="true" />
      </button>
    );

  
  const body = (
    <>
      {error && <p role="alert" className="px-3 py-2 text-xs text-destructive">{error}</p>}
      {(graph.stages?.length || graph.locks?.length) ? (
        <p className="border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground">
          {graph.stages?.map((stage) => `${stage.title} ${STAGE_STATUS_LABEL[stage.status]}`).join(" · ")}
          {graph.locks?.length ? `${graph.stages?.length ? " · " : ""}${graph.locks.length} 处范围锁定` : ""}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        <SuperDagGraph graph={graph} onOpenNode={openNode} />
      </div>
      {notice && (
        <p role="status" className="border-t border-border px-3 py-1.5 text-[11px] text-warning">
          {notice}
        </p>
      )}
    </>
  );

  const clearButton = (
    <button
      type="button"
      onClick={() => setConfirmClear(true)}
      disabled={clearing}
      aria-haspopup="dialog"
      aria-expanded={confirmClear}
      className="rounded-md border border-border bg-card px-1.5 py-1 text-[11px] text-muted-foreground hover:border-destructive/40 hover:text-destructive disabled:opacity-40"
    >
      清空
    </button>
  );

  return (
    <>
      <section
        aria-label="编排图"
        className="super-dag-card pointer-events-auto flex w-full min-w-0 basis-full flex-col overflow-hidden rounded-xl border border-border bg-card"
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-1.5">
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-controls={bodyId}
            className="super-dag-trigger inline-flex min-h-8 items-center gap-1.5 rounded-[7px] border border-transparent px-2 py-1 text-xs font-medium hover:border-border hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
          >
            <ChevronDown size={14} aria-hidden="true" />
            编排
            <span className="text-muted-foreground">{counts.live}</span>
          </button>
          <span className="text-[11px] text-muted-foreground">
            {PHASE_LABEL[graph.phase]}
          </span>
          <GraphCountsLine graph={graph} />
          <div className="ml-auto flex items-center gap-1">
            {clearButton}
            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-haspopup="dialog"
              aria-expanded={expanded}
              className="rounded-md border border-border bg-card px-1.5 py-1 text-[11px] text-muted-foreground"
            >
              展开
            </button>
          </div>
        </div>

        <div id={bodyId} className="flex max-h-[min(24rem,50dvh)] min-h-0 flex-1 flex-col overflow-auto">
          {body}
        </div>
      </section>

      {expanded && (
        <SuperDagDialog
          graph={graph}
          onClose={() => setExpanded(false)}
          clearButton={clearButton}
          paused={confirmClear}
        >
          {body}
        </SuperDagDialog>
      )}

      {confirmClear && (
        <ClearGraphDialog
          busy={clearing}
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => void clearGraph()}
        />
      )}
    </>
  );
}





function GraphCountsLine({ graph }: { graph: SuperGraph }) {
  const counts = graphCounts(graph);
  return (
    <span className="flex min-w-0 flex-wrap gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground">
      <span>{budgetText(graph)}</span>
      <span>{concurrencyText(graph)}</span>
      <span>运行 {counts.running}</span>
      {counts.failed > 0 && <span className="text-destructive">失败 {counts.failed}</span>}
      <span>对话 {counts.messages}</span>
    </span>
  );
}






function SuperDagDialog({
  graph,
  onClose,
  clearButton,
  paused,
  children,
}: {
  graph: SuperGraph;
  onClose: () => void;
  clearButton: ReactNode;
  
  paused: boolean;
  children: ReactNode;
}) {
  const dialogRef = useDialogFocus(onClose, paused);
  return (
    <DialogOverlay
      className="super-dag-dialog-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="编排图检视"
        style={{ width: "min(64rem, 100%)", maxWidth: "100%", padding: 0, maxHeight: "100%" }}
        className="dialog-content flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card"
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-1.5">
          <span className="text-xs font-semibold">编排图</span>
          <span className="text-[11px] text-muted-foreground">
            {PHASE_LABEL[graph.phase]}
          </span>
          <GraphCountsLine graph={graph} />
          <div className="ml-auto flex items-center gap-1">
            {clearButton}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭编排图检视"
              data-dialog-autofocus
              className="rounded-md border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground"
            >
              关闭
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
      </div>
    </DialogOverlay>
  );
}


function ClearGraphDialog({
  busy,
  onCancel,
  onConfirm,
}: {
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useDialogFocus(onCancel);
  return (
    <DialogOverlay
      className="super-dag-clear-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-label="清空编排数据"
        style={{ width: "min(24rem, 100%)", padding: 0 }}
        className="dialog-content flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      >
        <h2 className="text-sm font-semibold">清空编排数据？</h2>
        <p className="text-xs text-muted-foreground">
          运行中的子代理会停止，编排图、节点与通道记录会删除。子代理对话会保留。
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            data-dialog-autofocus
            className="rounded-md border border-border px-3 py-1.5 text-xs"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs font-medium text-destructive disabled:opacity-40"
          >
            确认清空
          </button>
        </div>
      </div>
    </DialogOverlay>
  );
}
