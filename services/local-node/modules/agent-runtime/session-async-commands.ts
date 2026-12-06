












export interface SessionAsyncCommand {
  
  id: string;
  
  runId: string;
  command: string;
  startedAt: string;
  state: "running" | "settled";
  endedAt: string | null;
  exitCode: number | null;
  error: string | null;
}


const SETTLED_PER_SESSION = 32;

const sessions = new Map<string, SessionAsyncCommand[]>();
const runningBySession = new Map<string, Set<SessionAsyncCommand>>();


function prune(sessionId: string, rows: SessionAsyncCommand[]): void {
  const settled = rows.filter((row) => row.state === "settled");
  const excess = settled.length - SETTLED_PER_SESSION;
  if (excess <= 0) return;
  const dropped = new Set(settled.slice(0, excess).map((row) => row.id));
  sessions.set(
    sessionId,
    rows.filter((row) => !dropped.has(row.id)),
  );
}

function rowsOf(sessionId: string): SessionAsyncCommand[] {
  let rows = sessions.get(sessionId);
  if (!rows) {
    rows = [];
    sessions.set(sessionId, rows);
  }
  return rows;
}


export function registerSessionAsyncCommand(input: {
  sessionId: string;
  commandTaskId: string;
  command: string;
  runId?: string;
  startedAt?: string;
}): SessionAsyncCommand {
  const rows = rowsOf(input.sessionId);
  const existing = rows.find((row) => row.id === input.commandTaskId);
  const running: SessionAsyncCommand = {
    id: input.commandTaskId,
    runId: input.runId ?? "",
    command: input.command,
    startedAt: input.startedAt ?? new Date().toISOString(),
    state: "running",
    endedAt: null,
    exitCode: null,
    error: null,
  };
  
  if (existing?.state === "running") return existing;
  const row = existing ? Object.assign(existing, running) : running;
  if (!existing) rows.push(row);
  let active = runningBySession.get(input.sessionId);
  if (!active) {
    active = new Set();
    runningBySession.set(input.sessionId, active);
  }
  active.add(row);
  return row;
}


export function settleSessionAsyncCommand(input: {
  sessionId: string;
  commandTaskId: string;
  exitCode?: number | null;
  error?: string | null;
  endedAt?: string;
}): void {
  const rows = sessions.get(input.sessionId);
  const row = rows?.find((item) => item.id === input.commandTaskId);
  if (!rows || !row) return;
  row.state = "settled";
  const active = runningBySession.get(input.sessionId);
  active?.delete(row);
  if (active?.size === 0) runningBySession.delete(input.sessionId);
  row.endedAt = input.endedAt ?? new Date().toISOString();
  row.exitCode = input.exitCode ?? null;
  row.error = input.error ?? null;
  prune(input.sessionId, rows);
}


export function listSessionAsyncCommands(sessionId: string): SessionAsyncCommand[] {
  return [...(sessions.get(sessionId) ?? [])];
}


export function runningSessionAsyncCommands(sessionId: string): SessionAsyncCommand[] {
  return [...(runningBySession.get(sessionId) ?? [])];
}


export function liveAsyncCommandSessionIds(): string[] {
  return [...runningBySession.keys()];
}









export function reconcileRunningSessionAsyncCommands(
  reason = "The tool host restarted; the task's outcome is unknown.",
): string[] {
  const endedAt = new Date().toISOString();
  const touched = [...runningBySession.keys()];
  for (const [sessionId, active] of runningBySession) {
    for (const row of active) {
      row.state = "settled";
      row.endedAt = endedAt;
      row.exitCode = null;
      row.error = row.error ?? reason;
    }
    prune(sessionId, sessions.get(sessionId)!);
  }
  runningBySession.clear();
  return touched;
}


export function dropSessionAsyncCommand(
  sessionId: string,
  commandTaskId: string,
): boolean {
  const rows = sessions.get(sessionId);
  if (!rows) return false;
  const index = rows.findIndex((row) => row.id === commandTaskId);
  if (index < 0) return false;
  if (rows[index].state === "running") return false;
  rows.splice(index, 1);
  if (!rows.length) sessions.delete(sessionId);
  return true;
}
