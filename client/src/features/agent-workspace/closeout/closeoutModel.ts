import type {
  AgentRun,
  AgentSession,
} from "../../../adapters/transport/agentRuntime";
import {
  toCloseoutReport,
  type CloseoutFacts,
  type CloseoutReport,
} from "../../../../../packages/contracts/closeout";

export interface CloseoutEntry {
  report: CloseoutReport;
  
  run: AgentRun | null;
  
  interactive: boolean;
}

const SETTLED_SESSION = new Set<AgentSession["status"]>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

const SETTLED_RUN = new Set<AgentRun["status"]>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

export function latestRunOf(
  runs: readonly AgentRun[],
): AgentRun | undefined {
  let latest: AgentRun | undefined;
  let latestAt = -Infinity;
  for (const run of runs) {
    const at = Date.parse(run.startedAt);
    const value = Number.isFinite(at) ? at : 0;
    if (!latest || value >= latestAt) {
      latest = run;
      latestAt = value;
    }
  }
  return latest;
}


export function readCloseoutReports(
  session: AgentSession | null | undefined,
): CloseoutReport[] {
  if (!session) return [];
  const metadata = session.sessionMetadata;
  const reports: CloseoutReport[] = [];
  const history = metadata?.closeouts;
  if (history && typeof history === "object" && !Array.isArray(history))
    for (const item of Object.values(history as Record<string, unknown>)) {
      const report = toCloseoutReport(item);
      if (report) reports.push(report);
    }
  const latest = toCloseoutReport(metadata?.closeout);
  if (latest && !reports.some((report) => report.runId === latest.runId))
    reports.push(latest);
  return reports.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}






export function selectCloseouts(
  session: AgentSession | null | undefined,
  runs: readonly AgentRun[],
): CloseoutEntry[] {
  if (!session) return [];
  const runById = new Map(runs.map((run) => [run.id, run]));
  const latest = latestRunOf(runs);
  const settledSession = SETTLED_SESSION.has(session.status);
  return readCloseoutReports(session)
    .map((report): CloseoutEntry | null => {
      const run = runById.get(report.runId) ?? null;
      if (run && !SETTLED_RUN.has(run.status)) return null;
      return {
        report,
        run,
        interactive:
          !report.decision &&
          settledSession &&
          run !== null &&
          run.id === latest?.id,
      };
    })
    .filter((entry): entry is CloseoutEntry => entry !== null);
}

export function closeoutFactsText(
  facts: CloseoutFacts | undefined,
  zh: boolean,
): string | null {
  if (!facts) return null;
  const parts: string[] = [];
  if (typeof facts.files === "number" && facts.files > 0)
    parts.push(zh ? `${facts.files} 个文件` : `${facts.files} files`);
  const passed = facts.verifications?.passed ?? 0;
  const failed = facts.verifications?.failed ?? 0;
  if (passed > 0)
    parts.push(zh ? `${passed} 项验证通过` : `${passed} checks passed`);
  if (failed > 0)
    parts.push(zh ? `${failed} 项检查未通过` : `${failed} checks failed`);
  return parts.length ? parts.join(" · ") : null;
}

export function closeoutStatusLabel(
  run: AgentRun | null | undefined,
  zh: boolean,
): string {
  if (run?.status === "completed" || !run) return zh ? "已完成" : "Completed";
  if (run.status === "failed") return zh ? "已中止" : "Stopped";
  return zh ? "已停止" : "Interrupted";
}


const collapsedKeys = new Set<string>();
const listeners = new Set<() => void>();



let activeKey: string | null = null;

export function setActiveCloseout(key: string | null): void {
  activeKey = key;
}

export function isActiveCloseout(key: string): boolean {
  return activeKey === null || activeKey === key;
}

export function claimActiveCloseout(key: string): void {
  
  activeKey = key;
}

export function releaseActiveCloseout(key: string): void {
  if (activeKey === key) activeKey = null;
}

export function closeoutKey(sessionId: string, runId: string): string {
  return `${sessionId}:${runId}`;
}

export function isCloseoutCollapsed(key: string): boolean {
  return collapsedKeys.has(key);
}

export function setCloseoutCollapsed(key: string, collapsed: boolean): void {
  if (collapsed === collapsedKeys.has(key)) return;
  if (collapsed) collapsedKeys.add(key);
  else collapsedKeys.delete(key);
  listeners.forEach((listener) => listener());
}

export function subscribeCloseoutUi(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
