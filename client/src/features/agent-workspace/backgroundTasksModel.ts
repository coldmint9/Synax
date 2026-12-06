import type {
  AgentSessionStatus,
  SessionBackgroundProcess,
  SessionEnvironmentSubagent,
} from "../../adapters/transport/agentRuntime";
import type {
  SuperGraph,
  SuperPhase,
} from "../../../../packages/contracts/super-coding";
import { isProcessRunning } from "./state/sessionProcessesStore";
import {
  formatElapsed,
  isRunLive,
  runTitle,
} from "./super-coding/superWorkflowBoardModel";
import { isSubagentActive } from "./subagentInteractions";
import { subagentTaskTitle } from "./subagentTaskTitle";

interface BackgroundTaskBase {
  id: string;
  title: string;
  startedAt: string;
  endedAt: string | null;
  live: boolean;
}

export type BackgroundTaskRow =
  | (BackgroundTaskBase & { kind: "command"; item: SessionBackgroundProcess })
  | (BackgroundTaskBase & { kind: "run"; item: SuperGraph })
  | (BackgroundTaskBase & {
      kind: "task";
      executorSessionId: string;
      status: AgentSessionStatus;
    });

export interface BackgroundTaskGroups {
  live: BackgroundTaskRow[];
  finished: BackgroundTaskRow[];
}

export const RUN_PHASE_LABEL: Record<SuperPhase, Record<"zh" | "en", string>> = {
  planning: { zh: "规划中", en: "Planning" },
  running: { zh: "执行中", en: "Running" },
  done: { zh: "已交付", en: "Delivered" },
  stopped: { zh: "已停止", en: "Stopped" },
  failed: { zh: "已失败", en: "Failed" },
};

function timeOf(value: string | null | undefined): number {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

export function taskClock(
  row: BackgroundTaskRow,
  now: number,
  locale: "zh" | "en",
): string {
  const endedAt = row.endedAt ? Date.parse(row.endedAt) : Number.NaN;
  const settledAt = Number.isFinite(endedAt) ? endedAt : timeOf(row.startedAt);
  const end = row.live ? now : settledAt;
  return formatElapsed(row.startedAt, end, locale);
}

export function backgroundTaskRows({
  processes,
  runs,
  subagents,
  locale,
}: {
  processes: SessionBackgroundProcess[];
  runs: SuperGraph[];
  subagents: readonly SessionEnvironmentSubagent[];
  locale: "zh" | "en";
}): BackgroundTaskGroups {
  
  
  const workflowExecutors = new Set(
    runs.flatMap((run) => run.nodes.map((node) => node.childSessionId)),
  );
  const commands = processes.filter((item) => item.kind !== "terminal");
  const rows: BackgroundTaskRow[] = [
    ...commands.map((item): BackgroundTaskRow => {
      const live = isProcessRunning(item);
      return {
        kind: "command",
        id: item.id,
        title: item.taskTitle?.trim() || item.command,
        startedAt: item.startedAt,
        endedAt: live ? null : (item.endedAt ?? null),
        live,
        item,
      };
    }),
    ...runs.map((run): BackgroundTaskRow => {
      const live = isRunLive(run);
      return {
        kind: "run",
        id: run.id,
        title: runTitle(run),
        startedAt: run.createdAt || run.updatedAt,
        endedAt: live ? null : run.updatedAt || run.createdAt,
        live,
        item: run,
      };
    }),
  ];
  for (const subagent of subagents) {
    if (subagent.workflowExecutor || workflowExecutors.has(subagent.id)) continue;
    const live = isSubagentActive(subagent.status) || subagent.status === "paused";
    rows.push({
      kind: "task",
      id: subagent.id,
      title: subagentTaskTitle(subagent, locale),
      startedAt: subagent.createdAt || subagent.updatedAt,
      endedAt: live ? null : (subagent.completedAt ?? subagent.updatedAt),
      live,
      executorSessionId: subagent.id,
      status: subagent.status,
    });
  }
  const live = rows
    .filter((row) => row.live)
    
    .sort((a, b) => timeOf(a.startedAt) - timeOf(b.startedAt));
  const finished = rows
    .filter((row) => !row.live)
    .sort((a, b) => timeOf(b.endedAt) - timeOf(a.endedAt));
  return { live, finished };
}
