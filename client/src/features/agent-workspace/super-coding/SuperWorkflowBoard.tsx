import { useState } from "react";
import { Terminal } from "@/shared/ui/icons";
import {
  isSuperRunOpen,
  type SuperGraph,
  type SuperNode,
  type SuperNodeKind,
} from "../../../../../packages/contracts/super-coding";
import { useLocale } from "../../../shared/hooks/useLocale";
import { openWorkspaceSubagent } from "../state/sessionWorkspaceStore";
import {
  stopSessionProcess,
  useSessionProcesses,
} from "../state/sessionProcessesStore";
import { useTerminalStore } from "../../terminal/terminalStore";
import type { SessionBackgroundProcess } from "../../../adapters/transport/agentRuntime";
import { useRightPanelHomeStore } from "../state/rightPanelHomeStore";
import { NODE_STATUS_LABEL } from "./superGraphModel";
import { subagentStatusKey } from "../SubagentIdentity";
import { useBackgroundTaskSubagents } from "../SessionEnvironmentContext";
import {
  backgroundTaskRows,
  RUN_PHASE_LABEL,
  taskClock,
  type BackgroundTaskRow,
} from "../backgroundTasksModel";
import {
  boardColumns,
  formatElapsed,
  nextUpLabel,
  runCanStop,
  runHeadline,
  runMatrix,
  type BoardLocale,
  type MatrixRow,
} from "./superWorkflowBoardModel";
import { useSuperGraph } from "./useSuperGraph";
import { useNow } from "./useNow";
import "./superWorkflowBoard.css";

interface Props {
  sessionId: string | null;
}

const KIND_LABEL: Record<SuperNodeKind, { zh: string; en: string }> = {
  task: { zh: "任务", en: "Task" },
  map: { zh: "扇出", en: "Map" },
  join: { zh: "汇合", en: "Join" },
  gate: { zh: "闸门", en: "Gate" },
  repeat: { zh: "轮次", en: "Repeat" },
};


const STOP_DEADLINE_MS = 15_000;

function withStopDeadline<T>(
  task: Promise<T>,
): Promise<{ value: T } | { timedOut: true }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), STOP_DEADLINE_MS);
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve({ value });
      },
      () => {
        clearTimeout(timer);
        resolve({ timedOut: true });
      },
    );
  });
}

function toneOf(run: SuperGraph): "live" | "failed" | "done" | "idle" {
  if (run.phase === "failed") return "failed";
  if (isSuperRunOpen(run.phase)) return "live";
  if (run.phase === "done") return "done";
  return "idle";
}


function StatusGrid({
  rows,
  showTitles = false,
}: {
  rows: MatrixRow[];
  showTitles?: boolean;
}) {
  if (!rows.length) return null;
  return (
    <div className="super-flow-grid" aria-hidden="true">
      {rows.map((row) => (
        <div key={row.id} className="super-flow-grid-row">
          {showTitles && row.title ? (
            <span className="super-flow-grid-label">{row.title}</span>
          ) : null}
          {row.cells.map((cell) => (
            <i key={cell.id} className="super-flow-cell" data-state={cell.status} />
          ))}
        </div>
      ))}
    </div>
  );
}

function StopButton({
  armed,
  busy,
  label,
  confirmLabel,
  onArm,
  onConfirm,
}: {
  armed: boolean;
  busy: boolean;
  label: string;
  confirmLabel: string;
  onArm: () => void;
  onConfirm: () => void;
}) {
  return (
    <button
      type="button"
      className="super-flow-stop"
      data-armed={armed ? "true" : undefined}
      disabled={busy}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (armed) onConfirm();
        else onArm();
      }}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}



export interface BackgroundTaskCounts {
  live: number;
  total: number;
}

function useBoardBackgroundTasks(sessionId: string | null, locale: BoardLocale) {
  const superState = useSuperGraph(sessionId);
  const { graph, runs } = superState;
  const processes = useSessionProcesses(sessionId);
  const subagents = useBackgroundTaskSubagents(sessionId);
  const rows = backgroundTaskRows({
    processes: processes.items,
    runs: runs.length > 0 ? runs : graph ? [graph] : [],
    subagents,
    locale,
  });
  return { ...superState, ...rows };
}


export function useBackgroundTaskCounts(
  sessionId: string | null,
): BackgroundTaskCounts {
  const { locale } = useLocale();
  const { live, finished } = useBoardBackgroundTasks(sessionId, locale === "zh" ? "zh" : "en");
  return { live: live.length, total: live.length + finished.length };
}

export function SuperWorkflowBoard({ sessionId }: Props) {
  const { locale, t } = useLocale();
  const zh = locale === "zh";
  const boardLocale: BoardLocale = zh ? "zh" : "en";
  const { live, finished, error, loading, refresh, sendCommand } =
    useBoardBackgroundTasks(sessionId, boardLocale);
  const now = useNow(live.length > 0);
  const focusRunId = useRightPanelHomeStore((state) => state.focusRunId);
  const consumeFocusRun = useRightPanelHomeStore((state) => state.consumeFocusRun);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [armedStop, setArmedStop] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  
  
  
  
  
  const syncFocusRun = (node: HTMLDivElement | null) => {
    if (!node || !focusRunId) return;
    const focused = consumeFocusRun();
    if (!focused) return;
    setExpandedId(focused);
  };

  
  
  const toggleRun = (runId: string) =>
    setExpandedId((current) => (current === runId ? null : runId));

  const stopRun = async (run: SuperGraph) => {
    if (stopping) return;
    setStopping(true);
    setNotice(null);
    const outcome = await withStopDeadline(
      sendCommand({ kind: "graph.stop", runId: run.id }),
    );
    setStopping(false);
    setArmedStop(null);
    if ("timedOut" in outcome) {
      setNotice(
        zh
          ? "停止请求尚未确认，正在重新同步编排状态。"
          : "Stop was not confirmed; re-reading the run.",
      );
      void refresh();
      return;
    }
    const result = outcome.value;
    if (!result.ok)
      setNotice(
        result.message ?? result.code ?? (zh ? "未能停止" : "Could not stop"),
      );
    else if (result.message) setNotice(result.message);
    
    
    void refresh();
  };

  const stopProcess = async (item: SessionBackgroundProcess) => {
    if (!sessionId) return;
    setStopping(true);
    setNotice(null);
    const failure = await stopSessionProcess(sessionId, item.id);
    setStopping(false);
    setArmedStop(null);
    if (failure) setNotice(failure);
  };

  const openProcessTerminal = (item: SessionBackgroundProcess) => {
    if (!item.terminalId || !item.projectId) return;
    void useTerminalStore.getState().openTerminal(item.projectId, item.terminalId);
  };

  const openNode = (node: SuperNode) => {
    if (!sessionId || !node.childSessionId) return;
    openWorkspaceSubagent(sessionId, node.childSessionId, node.title);
  };

  const renderRow = (row: BackgroundTaskRow) => {
    const key = `${row.kind}:${row.id}`;
    const elapsed = taskClock(row, now, boardLocale);
    if (row.kind === "command") {
      const item = row.item;
      return (
        <ProcessCard
          key={key}
          row={row}
          elapsed={elapsed}
          zh={zh}
          armed={armedStop === key}
          busy={stopping}
          onArm={() => setArmedStop(key)}
          onStop={() => void stopProcess(item)}
          onOpenTerminal={item.terminalId && item.projectId
            ? () => openProcessTerminal(item)
            : undefined}
        />
      );
    }
    if (row.kind === "run") {
      const run = row.item;
      return (
        <RunCard
          key={key}
          run={run}
          title={row.title}
          elapsed={elapsed}
          now={row.live ? now : Date.parse(row.endedAt ?? row.startedAt) || now}
          locale={boardLocale}
          armed={armedStop === key}
          busy={stopping}
          expanded={expandedId === run.id}
          onToggle={() => toggleRun(run.id)}
          onArm={() => setArmedStop(key)}
          onStop={row.live ? () => void stopRun(run) : undefined}
          onOpenNode={openNode}
        />
      );
    }
    const statusKey = subagentStatusKey(row.status);
    return (
      <article key={key} className="super-flow-run" data-tone={row.live ? "live" : "done"}>
        <button
          type="button"
          className="super-flow-run-hit"
          onClick={() => {
            if (sessionId) openWorkspaceSubagent(sessionId, row.executorSessionId, row.title);
          }}
        >
          <span className="super-flow-run-top">
            <span className="super-flow-run-title">{row.title}</span>
            <time className="super-flow-clock" dateTime={row.startedAt}>{elapsed}</time>
          </span>
          <span className="super-flow-meta">{statusKey ? t(statusKey) : row.status}</span>
        </button>
      </article>
    );
  };

  return (
    <div ref={syncFocusRun} className="super-flow">
      <div className="super-flow-viewport">
        <section
          className="super-flow-list"
          aria-label={zh ? "后台任务列表" : "Background task list"}
        >
          <div className="super-flow-head">
            <h2>{zh ? "后台任务" : "Background tasks"}</h2>
          </div>
          {error ? (
            <p className="super-flow-error" role="alert">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="super-flow-error" role="status">
              {notice}
            </p>
          ) : null}

          {!loading && live.length === 0 && finished.length === 0 ? (
            <div className="super-flow-empty">
              <strong>{zh ? "还没有后台任务" : "No background tasks yet"}</strong>
            </div>
          ) : null}

          {live.length ? (
            <div className="super-flow-section">
              <div className="super-flow-kicker">{zh ? "进行中" : "Live"}</div>
              <div className="super-flow-live">
                {live.map(renderRow)}
              </div>
            </div>
          ) : null}

          {finished.length ? (
            <div className="super-flow-section">
              {finished.map(renderRow)}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}






function ProcessCard({
  row,
  elapsed,
  zh,
  armed,
  busy,
  onArm,
  onStop,
  onOpenTerminal,
}: {
  row: Extract<BackgroundTaskRow, { kind: "command" }>;
  elapsed: string;
  zh: boolean;
  armed: boolean;
  busy: boolean;
  onArm: () => void;
  onStop: () => void;
  onOpenTerminal?: () => void;
}) {
  const { item, live: running } = row;
  const ports = item.ports?.length ? item.ports.join(", ") : null;
  const status = running
    ? zh
      ? "运行中"
      : "Running"
    : item.exitCode === null
      ? zh
        ? "已结束"
        : "Finished"
      : zh
        ? `退出码 ${item.exitCode}`
        : `Exit ${item.exitCode}`;
  return (
    <article className="super-flow-run" data-tone={running ? "live" : "done"}>
      <div className="super-flow-run-hit">
        <span className="super-flow-run-top">
          <span className="super-flow-run-title" title={item.command}>
            {row.title}
          </span>
          <time className="super-flow-clock" dateTime={item.startedAt}>
            {elapsed}
          </time>
        </span>
        {item.cwd ? <p className="super-flow-run-copy">{item.cwd}</p> : null}
        <div className="super-flow-meta">
          <span className="super-flow-kind">{zh ? "进程" : "Process"}</span>
          <span>{status}</span>
          {ports ? <span>:{ports}</span> : null}
        </div>
      </div>
      {onOpenTerminal || running ? (
        <div className="super-flow-actions">
          {onOpenTerminal ? (
            <button
              type="button"
              className="super-flow-open"
              aria-label={zh ? "打开终端" : "Open terminal"}
              title={zh ? "打开终端" : "Open terminal"}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onOpenTerminal();
              }}
            >
              <Terminal size={12} aria-hidden />
            </button>
          ) : null}
          {running ? (
            <StopButton
              armed={armed}
              busy={busy}
              label={zh ? "停止" : "Stop"}
              confirmLabel={zh ? "确认停止" : "Confirm stop"}
              onArm={onArm}
              onConfirm={onStop}
            />
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function RunCard({
  run,
  title,
  elapsed,
  now,
  locale,
  armed,
  busy,
  expanded,
  onToggle,
  onArm,
  onStop,
  onOpenNode,
}: {
  run: SuperGraph;
  title: string;
  elapsed: string;
  now: number;
  locale: BoardLocale;
  armed: boolean;
  busy: boolean;
  expanded: boolean;
  onToggle: () => void;
  onArm?: () => void;
  onStop?: () => void;
  onOpenNode: (node: SuperNode) => void;
}) {
  const zh = locale === "zh";
  const canStop = Boolean(onStop) && runCanStop(run);
  const next = nextUpLabel(run);
  
  const summary =
    (run.phase === "failed" ? run.phaseError : null) ??
    run.nodes.find((node) => node.summary)?.summary;
  return (
    <article
      className="super-flow-run"
      data-tone={toneOf(run)}
      data-expanded={expanded ? "true" : undefined}
    >
      <button
        type="button"
        className="super-flow-run-hit"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="super-flow-run-top">
          <span className="super-flow-run-title">{title}</span>
          <time className="super-flow-clock" dateTime={run.createdAt}>
            {elapsed}
          </time>
        </span>
        {summary ? (
          <p className="super-flow-run-copy" title={summary}>
            {summary}
          </p>
        ) : null}
        <div className="super-flow-meta">
          <span>{RUN_PHASE_LABEL[run.phase][locale]}</span>
          <span>{runHeadline(run, locale)}</span>
          {next ? <span>{zh ? `下一步 ${next}` : `Up next ${next}`}</span> : null}
        </div>
        <StatusGrid rows={runMatrix(run)} showTitles />
      </button>
      {canStop ? (
        <div className="super-flow-actions">
          <StopButton
            armed={armed}
            busy={busy}
            label={zh ? "停止" : "Stop"}
            confirmLabel={zh ? "确认停止" : "Confirm stop"}
            onArm={() => onArm?.()}
            onConfirm={() => onStop?.()}
          />
        </div>
      ) : null}
      {expanded ? (
        <div className="super-flow-run-body">
          <RunFlow run={run} now={now} locale={locale} onOpenNode={onOpenNode} />
        </div>
      ) : null}
    </article>
  );
}

function RunFlow({
  run,
  now,
  locale,
  onOpenNode,
}: {
  run: SuperGraph;
  now: number;
  locale: BoardLocale;
  onOpenNode: (node: SuperNode) => void;
}) {
  
  
  const groups = boardColumns(run, locale).filter(
    (column) => column.nodes.length > 0,
  );
  if (!groups.length) return null;
  return (
    <div className="super-flow-groups">
      {groups.map((group) => (
        <section
          key={group.id}
          className="super-flow-group"
          data-status={group.status}
        >
          <header>
            <b>{group.title}</b>
            <span>{group.nodes.length}</span>
          </header>
          {group.nodes.map(({ node, items }) => (
            <NodeCard
              key={node.id}
              node={node}
              items={items}
              now={now}
              locale={locale}
              onOpen={onOpenNode}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function NodeCard({
  node,
  items,
  now,
  locale,
  onOpen,
}: {
  node: SuperNode;
  items: SuperNode[];
  now: number;
  locale: BoardLocale;
  onOpen: (node: SuperNode) => void;
}) {
  const zh = locale === "zh";
  const kind = node.kind && node.kind !== "task" ? KIND_LABEL[node.kind][locale] : null;
  const interactive = Boolean(node.childSessionId);
  
  
  const settled =
    node.status === "completed" ||
    node.status === "failed" ||
    node.status === "cancelled";
  const elapsed =
    node.status === "queued" || node.status === "archived"
      ? null
      : settled
        ? formatElapsed(
            node.createdAt,
            Date.parse(node.updatedAt || node.createdAt) || now,
            locale,
          )
        : formatElapsed(node.updatedAt || node.createdAt, now, locale);
  const doneItems = items.filter((item) => item.status === "completed" || item.status === "failed").length;
  return (
    <button
      type="button"
      className="super-flow-node"
      data-status={node.status}
      data-interactive={interactive ? "true" : undefined}
      disabled={!interactive}
      onClick={() => {
        if (interactive) onOpen(node);
      }}
    >
      <span className="super-flow-node-top">
        <b>{node.title}</b>
        {kind ? <span className="super-flow-kind">{kind}</span> : null}
        {elapsed ? <span className="super-flow-clock">{elapsed}</span> : null}
      </span>
      <span className="super-flow-node-meta">
        <span>{NODE_STATUS_LABEL[node.status]}</span>
        {items.length ? (
          <span>
            {zh ? `${doneItems}/${items.length} 项` : `${doneItems}/${items.length} items`}
          </span>
        ) : null}
      </span>
      {items.length ? (
        <>
          <StatusGrid
            rows={[
              {
                id: node.id,
                cells: items.map((item) => ({ id: item.id, status: item.status })),
              },
            ]}
          />
          <span className="super-flow-items">
            {items.map((item) => (
              <span key={item.id} className="super-flow-item" data-status={item.status}>
                {item.title}
              </span>
            ))}
          </span>
        </>
      ) : null}
    </button>
  );
}
