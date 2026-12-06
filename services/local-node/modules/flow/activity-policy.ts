






import type { FlowActivityCounts, FlowActivityKind, FlowActivityPoint, FlowWorkStage } from "../../../../packages/contracts/flow.js";

import { ACTION_TITLE_KEY } from "../../infrastructure/llm-runtime/tool-action-title.js";


export interface FlowToolCallRow {
  id: string;
  toolId: string;
  category: string;
  mutability?: string;
  status: string;
  startedAt: string;
  inputSummary?: string | null;
  inputRef?: unknown;
}

export interface FlowActivity {
  points: FlowActivityPoint[];
  counts: FlowActivityCounts;
}

export const FLOW_ACTIVITY_TEXT_MAX = 160;





function isBookkeeping(row: FlowToolCallRow): boolean {
  if (row.category === "skill" || /^skill[._]load$/.test(row.toolId)) return true;
  return row.category === "task" && !row.toolId.startsWith("subagent.");
}

export function activityKind(row: Pick<FlowToolCallRow, "category" | "mutability">): FlowActivityKind {
  switch (row.category) {
    case "high_risk":
      return "high";
    case "shell":
    case "external_execution":
      return "exec";
    case "mcp":
      return "net";
    case "write":
      return "write";
    case "read":
    case "context":
      return row.mutability === "write" ? "write" : "read";
    default:
      return row.mutability === "write" ? "write" : "tool";
  }
}

const WORK_STAGE_BY_KIND = {
  read: "reading",
  write: "editing",
  exec: "running",
  high: "running",
  net: "searching",
  tool: "working",
} as const satisfies Record<FlowActivityKind, FlowWorkStage>;


export function workStageForTool(row: Pick<FlowToolCallRow, "toolId" | "category" | "mutability" | "status">): FlowWorkStage | undefined {
  if (row.status !== "running" && row.status !== "pending") return undefined;
  if (row.toolId === "flow.post") return "replying";
  if (row.toolId === "thread.inspect") return "checking";
  if (row.toolId === "thread.start" || row.toolId === "peer.ask" || row.toolId.startsWith("subagent.")) return "delegating";
  if (row.category === "task") return undefined;
  return WORK_STAGE_BY_KIND[activityKind(row)];
}

function pointState(status: string): FlowActivityPoint["state"] {
  if (status === "pending" || status === "running") return "running";
  if (status === "failed" || status === "denied" || status === "blocked" || status === "cancelled") return "failed";
  return "done";
}

const TARGET_KEYS = ["command", "path", "file_path", "filePath", "pattern", "query", "url", "skillId", "name"] as const;


function titleOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const title = value.trim();
  return title ? title : undefined;
}








const SERIALIZED_TITLE = /(?:^|[,{])\s*"actionTitle"\s*:\s*("(?:[^"\\]|\\.)*")/;


function summaryTitle(summary: string): string | undefined {
  if (!summary.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(summary);
    const title = titleOf(
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)[ACTION_TITLE_KEY]
        : undefined,
    );
    if (title) return title;
  } catch {
    
  }
  const match = SERIALIZED_TITLE.exec(summary);
  if (!match) return undefined;
  try {
    return titleOf(JSON.parse(match[1]!));
  } catch {
    
    return undefined;
  }
}







function actionTitle(row: FlowToolCallRow): string | undefined {
  const args = row.inputRef;
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const title = titleOf((args as Record<string, unknown>)[ACTION_TITLE_KEY]);
    if (title) return title;
  }
  return summaryTitle((row.inputSummary ?? "").trim());
}

function target(row: FlowToolCallRow): string {
  const args = row.inputRef;
  if (args && typeof args === "object") {
    const record = args as Record<string, unknown>;
    for (const key of TARGET_KEYS) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    if (Array.isArray(record.argv) && record.argv.every((v) => typeof v === "string")) return (record.argv as string[]).join(" ");
  }
  return (row.inputSummary ?? "").trim();
}

function clip(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > FLOW_ACTIVITY_TEXT_MAX ? `${line.slice(0, FLOW_ACTIVITY_TEXT_MAX - 1)}…` : line;
}


export function activityText(row: FlowToolCallRow, kind: FlowActivityKind = activityKind(row)): string {
  
  
  const title = actionTitle(row);
  if (title) return clip(title);
  const what = target(row);
  if (!what) return row.toolId;
  return clip(kind === "exec" ? what : `${row.toolId} ${what}`);
}





export function projectActivity(rows: readonly FlowToolCallRow[], limit: number): FlowActivity {
  const counts: FlowActivityCounts = { all: 0, writes: 0, risky: 0, failed: 0 };
  const points: FlowActivityPoint[] = [];
  const ordered = [...rows].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const row of ordered) {
    if (isBookkeeping(row)) continue;
    const kind = activityKind(row);
    const state = pointState(row.status);
    counts.all += 1;
    if (kind === "write" || kind === "exec") counts.writes += 1;
    if (kind === "high" || kind === "net") counts.risky += 1;
    if (state === "failed") counts.failed += 1;
    points.push({ id: row.id, at: row.startedAt, kind, text: activityText(row, kind), state });
  }
  return { points: limit > 0 ? points.slice(-limit) : [], counts };
}


export function currentActivity(points: readonly FlowActivityPoint[]): string | undefined {
  for (let i = points.length - 1; i >= 0; i -= 1) if (points[i]!.state === "running") return points[i]!.text;
  return undefined;
}
