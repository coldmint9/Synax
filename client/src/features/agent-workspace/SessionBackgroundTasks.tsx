import { useTerminalStore } from "../terminal/terminalStore";
import {
  openWorkspaceSubagent,
  useSessionWorkspaceStore,
  workspaceLayoutOf,
} from "./state/sessionWorkspaceStore";
import {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { PopoverGroup } from "@headlessui/react";
import {
  Popover,
  PopoverButton,
  PopoverPanel,
} from "@/shared/ui/ui/Popover";
import { ClipboardList, Route, Terminal, Trash2 } from "@/shared/ui/icons";
import { BellOff, Pause, Play, Square } from "lucide-react";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import type { WorkspaceEnvironmentView } from "./workspaceEnvironmentView";
import { terminalApi } from "../../adapters/transport/terminal";
import { useLocale } from "../../shared/hooks/useLocale";
import { handleError } from "../../shared/lib/errors";
import { ActivityStatus } from "../../shared/ui/beautiful-ui/ActivityStatus";
import { WorkspaceSection } from "./WorkspaceSection";
import "./sessionBackgroundTasks.css";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import {
  EMPTY_PROCESSES,
  applySessionProcessItems,
  invalidateSessionProcessReads,
  isProcessRunning,
  sessionProcessSnapshot,
  subscribeSessionProcesses,
} from "./state/sessionProcessesStore";
import { useSuperGraph } from "./super-coding/useSuperGraph";
import { useNow } from "./super-coding/useNow";
import { runHeadline } from "./super-coding/superWorkflowBoardModel";
import {
  RUN_PHASE_LABEL,
  backgroundTaskRows,
  taskClock,
  type BackgroundTaskRow,
} from "./backgroundTasksModel";
import type { SessionBackgroundProcess } from "../../adapters/transport/agentRuntime";
import { useRightPanelHomeStore } from "./state/rightPanelHomeStore";
import { subagentStatusKey } from "./SubagentIdentity";
import { useBackgroundTaskSubagents } from "./SessionEnvironmentContext";
import { SessionTerminalSessions } from "./SessionTerminalSessions";
import { useTerminalProjectSessions } from "../terminal-use/useTerminalUse";

export function SessionBackgroundTasks({
  sessionId,
  environment,
  projectId,
}: {
  sessionId: string;
  environment?: WorkspaceEnvironmentView | null;
  
  projectId?: string | null;
}) {
  const { locale, t } = useLocale();
  const zh = locale === "zh";
  const [busy, setBusy] = useState<{
    id: string;
    action: "stop" | "delete" | "stop-delete" | "pause" | "resume" | "cancel";
  } | null>(null);
  const drawerOpen = useTerminalStore((state) => state.open);
  const activeTerminal = useTerminalStore((state) => state.activeId);
  const selectedRootId = useSessionWorkspaceStore((state) => {
    const layout = workspaceLayoutOf(state);
    return (
      layout.selectedRootId ??
      layout.tabs.find((tab) => tab.id === layout.activeTabId)?.rootId
    );
  });
  const root =
    environment?.repositories?.find((item) => item.rootId === selectedRootId) ??
    environment?.repositories?.[0];
  const generation = useRef(0);
  const busyRef = useRef(false);
  
  
  const subscribeProcesses = useCallback(
    (listener: () => void) => subscribeSessionProcesses(sessionId, listener),
    [sessionId],
  );
  const snapshot = useSyncExternalStore(
    subscribeProcesses,
    () => sessionProcessSnapshot(sessionId),
    () => EMPTY_PROCESSES,
  );
  const items = snapshot.items;
  
  
  const [scope, setScope] = useState(sessionId);
  if (scope !== sessionId) {
    setScope(sessionId);
    generation.current += 1;
    busyRef.current = false;
    setBusy(null);
  }

  const superState = useSuperGraph(sessionId);
  const runs =
    superState.runs.length > 0
      ? superState.runs
      : superState.graph
        ? [superState.graph]
        : [];
  
  
  
  const settled = items.filter(
    (item) => item.kind !== "terminal" && !isProcessRunning(item),
  );
  const subagents = useBackgroundTaskSubagents(environment ? null : sessionId);
  const { live, finished } = backgroundTaskRows({
    processes: items,
    runs,
    subagents: environment?.subagents ?? subagents,
    locale: locale === "zh" ? "zh" : "en",
  });
  const now = useNow(live.length > 0);
  const total = live.length + finished.length;
  
  
  
  const myTerminals = useTerminalProjectSessions(projectId ?? null).filter(
    (item) => item.ownerSessionId === sessionId,
  );

  async function act(id: string, action: "stop" | "delete" | "stop-delete") {
    if (busyRef.current) return;
    const current = generation.current;
    busyRef.current = true;
    setBusy({ id, action });
    invalidateSessionProcessReads(sessionId);
    try {
      if (action === "stop-delete") {
        const stopped = await agentRuntimeApi.stopSessionProcess(sessionId, id);
        if (current === generation.current) {
          applySessionProcessItems(sessionId, stopped.items);
        }
      }
      const result = await (
        action === "stop"
          ? agentRuntimeApi.stopSessionProcess
          : agentRuntimeApi.deleteSessionProcess
      )(sessionId, id);
      if (current === generation.current) {
        applySessionProcessItems(sessionId, result.items);
        if (action === "stop") {
          
          const stopped = items.find((item) => item.id === id);
          const stoppedProject = stopped?.projectId ?? environment?.projectId;
          if (stopped?.terminalId && stoppedProject) {
            try {
              useTerminalStore
                .getState()
                .update(
                  await terminalApi.get(stoppedProject, stopped.terminalId),
                );
            } catch {
            }
          }
        }
        if (action !== "stop") {
          useTerminalStore.getState().closeTab(id);
          useTerminalStore.getState().closeTab(`legacy:${id}`);
        }
      }
    } catch (error) {
      if (current === generation.current) handleError(error);
    } finally {
      if (current === generation.current) {
        busyRef.current = false;
        setBusy(null);
      }
    }
  }

  async function changeWatch(item: SessionBackgroundProcess, action: "pause" | "resume" | "cancel") {
    if (!item.watch || busyRef.current) return;
    const current = generation.current;
    busyRef.current = true;
    setBusy({ id: item.id, action });
    invalidateSessionProcessReads(sessionId);
    try {
      const result = await agentRuntimeApi.updateTaskWatch(sessionId, item.watch.runId, action);
      if (generation.current === current) applySessionProcessItems(sessionId, result.items);
    } catch (error) {
      if (generation.current === current) handleError(error);
    } finally {
      if (generation.current === current) {
        busyRef.current = false;
        setBusy(null);
      }
    }
  }

  async function deleteAll() {
    if (busyRef.current) return;
    const current = generation.current;
    
    
    const targets = settled;
    if (!targets.length) return;
    busyRef.current = true;
    setBusy({ id: "*all*", action: "delete" });
    invalidateSessionProcessReads(sessionId);
    try {
      const outcomes = await Promise.allSettled(
        targets.map((item) =>
          agentRuntimeApi.deleteSessionProcess(sessionId, item.id),
        ),
      );
      const result = await agentRuntimeApi.listSessionProcesses(sessionId);
      if (current === generation.current) {
        applySessionProcessItems(sessionId, result.items);
        for (const item of targets) {
          useTerminalStore.getState().closeTab(item.id);
          useTerminalStore.getState().closeTab(`legacy:${item.id}`);
        }
        const failed = outcomes.find(
          (outcome) => outcome.status === "rejected",
        );
        if (failed)
          throw failed.reason instanceof Error
            ? failed.reason
            : new Error(String(failed.reason));
      }
    } catch (error) {
      if (current === generation.current) handleError(error);
    } finally {
      if (current === generation.current) {
        busyRef.current = false;
        setBusy(null);
      }
    }
  }

  if (total === 0 && myTerminals.length === 0) return null;

  const openProcess = (item: SessionBackgroundProcess) => {
    const projectId = item.projectId ?? environment?.projectId;
    if (!projectId) return;
    if (item.terminalId)
      void useTerminalStore
        .getState()
        .openTerminal(projectId, item.terminalId);
    else
      useTerminalStore.getState().openLegacy({
        sessionId,
        projectId,
        process: item,
        cwd:
          root?.workspacePath ??
          environment?.workspacePath ??
          "",
      });
  };

  const renderRow = (row: BackgroundTaskRow) => {
    const clock = (
      <time className="bui-process-clock" dateTime={row.startedAt}>
        {taskClock(row, now, zh ? "zh" : "en")}
      </time>
    );
    if (row.kind === "run") {
      const run = row.item;
      return (
        <div
          className="bui-process-row"
          key={`run:${row.id}`}
          data-kind="run"
        >
          <button
            type="button"
            className="bui-process-command"
            title={row.title}
            onClick={() =>
              useRightPanelHomeStore.getState().openWorkflows(run.id)
            }
          >
            <span className="bui-process-icon" aria-hidden="true">
              <Route size={12} />
            </span>
            <span className="bui-process-body">
              <span className="bui-process-top">
                <span className="bui-process-title">{row.title}</span>
                {clock}
              </span>
              <span className="bui-process-meta">
                <span>
                  {RUN_PHASE_LABEL[run.phase][zh ? "zh" : "en"]}
                </span>
                <span>{runHeadline(run, zh ? "zh" : "en")}</span>
              </span>
            </span>
          </button>
        </div>
      );
    }
    if (row.kind === "task") {
      const statusKey = subagentStatusKey(row.status);
      return (
        <div
          className="bui-process-row"
          key={`task:${row.id}`}
          data-kind="task"
        >
          <button
            type="button"
            className="bui-process-command"
            title={row.title}
            onClick={() =>
              openWorkspaceSubagent(sessionId, row.executorSessionId, row.title)
            }
          >
            <span className="bui-process-icon" aria-hidden="true">
              <ClipboardList size={12} />
            </span>
            <span className="bui-process-body">
              <span className="bui-process-top">
                <span className="bui-process-title">{row.title}</span>
                {clock}
              </span>
              <span className="bui-process-meta">
                <span>{statusKey ? t(statusKey) : row.status}</span>
              </span>
            </span>
          </button>
        </div>
      );
    }
    const item = row.item;
    const live = row.live;
    const livePorts = live ? (item.ports ?? []) : [];
    const deleteProps = {
      disabled: busy !== null,
      className: "ws-icon-button bui-process-delete",
      "aria-label": `${zh ? "删除记录" : "Delete record"} ${item.command}`,
      title: live
        ? zh
          ? "停止并删除记录"
          : "Stop and delete record"
        : zh
          ? "删除记录（不删除文件）"
          : "Delete record (keeps files)",
    };
    const deleteIcon =
      busy?.id === item.id && busy.action !== "stop" ? (
        <LoadingIcon size={12} />
      ) : (
        <Trash2 size={12} />
      );
    const open =
      drawerOpen &&
      (activeTerminal === item.terminalId ||
        activeTerminal === `legacy:${item.id}`);
    return (
      <div
        className={`bui-process-row${livePorts.length ? " bui-process-row--ports" : ""}`}
        key={`command:${item.id}`}
        data-kind="command"
      >
        <div className="bui-process-info">
          <button
            type="button"
            className="bui-process-command"
            data-terminal-open={item.terminalId}
            aria-expanded={open}
            title={item.command}
            onClick={() => openProcess(item)}
          >
            <span className="bui-process-icon" aria-hidden="true">
              <Terminal size={12} />
            </span>
            <span className="bui-process-body">
              <span className="bui-process-top">
                <span className="bui-process-title">{row.title}</span>
                {clock}
              </span>
              <span className="bui-process-meta">
                {!live && (
                  <ActivityStatus
                    status={
                      item.exitCode === null
                        ? "cancelled"
                        : item.exitCode === 0
                          ? "completed"
                          : "failed"
                    }
                  />
                )}
                {item.watch && <span>{item.watch.paused ? (zh ? "已暂停跟进" : "Watch paused") : (zh ? "正在跟进" : "Watching")}</span>}
                {item.pid && <span>PID {item.pid}</span>}
                {livePorts.map((port) => (
                  <span
                    key={port}
                    className="bui-process-port"
                    title={
                      zh ? `服务端口 :${port}` : `Service port :${port}`
                    }
                  >
                    :{port}
                  </span>
                ))}
              </span>
            </span>
          </button>
        </div>
        <div className="bui-process-actions">
          {item.watch && <>
            <button type="button" className="ws-icon-button" disabled={busy !== null}
              title={item.watch.paused ? (zh ? "继续跟进" : "Resume watch") : (zh ? "暂停跟进" : "Pause watch")}
              aria-label={item.watch.paused ? (zh ? "继续跟进" : "Resume watch") : (zh ? "暂停跟进" : "Pause watch")}
              onClick={() => void changeWatch(item, item.watch?.paused ? "resume" : "pause")}>
              {item.watch.paused ? <Play size={12} /> : <Pause size={12} />}
            </button>
            <button type="button" className="ws-icon-button" disabled={busy !== null}
              title={zh ? "取消跟进" : "Cancel watch"} aria-label={zh ? "取消跟进" : "Cancel watch"}
              onClick={() => void changeWatch(item, "cancel")}><BellOff size={12} /></button>
          </>}
          {live && (
            <button
              type="button"
              disabled={busy !== null}
              className="ws-icon-button"
              aria-label={`${zh ? "终止" : "Stop"} ${item.command}`}
              title={
                zh
                  ? "停止服务及其子进程"
                  : "Stop service and its children"
              }
              onClick={() => void act(item.id, "stop")}
            >
              {busy?.id === item.id && busy.action === "stop" ? (
                <LoadingIcon size={12} />
              ) : (
                <Square size={12} />
              )}
            </button>
          )}
          {live ? (
            <DeleteConfirmation
              key={`${sessionId}:${item.id}`}
              triggerProps={deleteProps}
              icon={deleteIcon}
              zh={zh}
              onConfirm={() => void act(item.id, "stop-delete")}
            />
          ) : (
            <button
              {...deleteProps}
              type="button"
              onClick={() => void act(item.id, "delete")}
            >
              {deleteIcon}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <WorkspaceSection
      className="bui-processes"
      storageKey={`${sessionId}:services`}
      icon={<Terminal size={13} />}
      title={zh ? "后台任务" : "Background tasks"}
      count={total}
      actions={
        settled.length > 0 && (
          <button
            type="button"
            className="ws-icon-button"
            disabled={busy !== null}
            aria-label={
              zh ? "清空已结束的后台任务" : "Clear finished background tasks"
            }
            title={
              zh
                ? "删除已结束任务的记录；正在运行的任务不受影响"
                : "Delete finished task records; running tasks are left alone"
            }
            onClick={() => void deleteAll()}
          >
            {busy?.id === "*all*" ? (
              <LoadingIcon size={13} />
            ) : (
              <Trash2 size={13} />
            )}
          </button>
        )
      }
    >
      
      <SessionTerminalSessions
        sessionId={sessionId}
        projectId={projectId ?? null}
        sessions={myTerminals}
      />
      
      <PopoverGroup className="contents">
        {live.map(renderRow)}
        {finished.map(renderRow)}
      </PopoverGroup>
    </WorkspaceSection>
  );
}

interface DeleteConfirmationProps {
  triggerProps: ButtonHTMLAttributes<HTMLButtonElement>;
  icon: ReactNode;
  zh: boolean;
  onConfirm: () => void;
}

function DeleteConfirmation(props: DeleteConfirmationProps) {
  return (
    <Popover>
      {({ open, close }) => (
        <DeleteConfirmationContent {...props} open={open} close={close} />
      )}
    </Popover>
  );
}

function DeleteConfirmationContent({
  triggerProps,
  icon,
  zh,
  onConfirm,
  open,
  close,
}: DeleteConfirmationProps & { open: boolean; close: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const hoverClose = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHoverClose = () => {
    if (hoverClose.current) clearTimeout(hoverClose.current);
    hoverClose.current = null;
  };
  const scheduleHoverClose = () => {
    cancelHoverClose();
    hoverClose.current = setTimeout(() => {
      hoverClose.current = null;
      
      if (!panel.current?.contains(document.activeElement)) close();
    }, 250);
  };
  
  const attachTrigger = useCallback((node: HTMLButtonElement | null) => {
    trigger.current = node;
    if (!node) return undefined;
    return () => {
      if (hoverClose.current) {
        clearTimeout(hoverClose.current);
        hoverClose.current = null;
      }
    };
  }, []);
  
  
  
  const attachPanel = useCallback((node: HTMLDivElement | null) => {
    panel.current = node;
    if (!node) {
      cancelHoverClose();
      return undefined;
    }
    if (triggerProps.disabled) close();
    return () => {
      cancelHoverClose();
      if (panel.current === node) panel.current = null;
    };
  }, [close, triggerProps.disabled]);
  return (
    <>
      <PopoverButton
        {...triggerProps}
        ref={attachTrigger}
        onMouseEnter={() => {
          cancelHoverClose();
          
          if (!open && !triggerProps.disabled) trigger.current?.click();
        }}
        onMouseLeave={scheduleHoverClose}
      >
        {icon}
      </PopoverButton>
      <PopoverPanel
        ref={attachPanel}
        anchor={{ to: "top end", gap: 6, padding: 8 }}
        className="bui-process-confirm"
        onMouseEnter={cancelHoverClose}
        onMouseLeave={scheduleHoverClose}
        role="dialog"
        aria-label={zh ? "停止并删除？" : "Stop and delete?"}
      >
        <div ref={panel}>
          <h3 className="text-xs font-semibold">{zh ? "停止并删除？" : "Stop and delete?"}</h3>
          <p>
            {zh
              ? "将停止服务及其子进程，并删除记录。文件会保留。"
              : "Stop this service and its children, then delete the record. Files will be kept."}
          </p>
          <div className="bui-process-confirm-actions">
            <button type="button" onClick={() => close()}>
              {zh ? "取消" : "Cancel"}
            </button>
            <button
              type="button"
              className="bui-process-confirm-delete"
              disabled={triggerProps.disabled}
              onClick={() => {
                close();
                onConfirm();
              }}
            >
              {zh ? "停止并删除" : "Stop and delete"}
            </button>
          </div>
        </div>
      </PopoverPanel>
    </>
  );
}
