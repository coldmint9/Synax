import type {
  SuperCommand,
  SuperCommandResult,
  SuperGraph,
} from "../../../../../packages/contracts/super-coding";
import { focusSuperRun } from "../../../../../packages/contracts/super-coding";
import { superCodingApi } from "../../../adapters/transport/super-coding";
import { subscribe } from "../../../adapters/transport/runtimeEventBus";










export interface SuperGraphState {
  graph: SuperGraph | null;
  runs: SuperGraph[];
  loading: boolean;
  error: string | null;
}

export const EMPTY_SUPER_GRAPH: SuperGraphState = Object.freeze({
  graph: null,
  runs: [],
  loading: false,
  error: null,
});

interface SuperGraphEntry {
  snapshot: SuperGraphState;
  listeners: Set<() => void>;
  
  revision: number;
  debounce: ReturnType<typeof setTimeout> | null;
  release: () => void;
  disposed: boolean;
}

const superGraphEntries = new Map<string, SuperGraphEntry>();

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseEvent(event: MessageEvent): Record<string, unknown> | null {
  try {
    const data = JSON.parse(event.data) as Record<string, unknown>;
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function sessionIdFromEvent(event: MessageEvent): string | null {
  const data = parseEvent(event);
  return typeof data?.sessionId === "string" ? data.sessionId : null;
}







function reportsChildProgress(event: MessageEvent): boolean {
  const patch = parseEvent(event)?.patch;
  if (!patch || typeof patch !== "object") return false;
  const entries = patch as Record<string, unknown>;
  if (typeof entries.status === "string") return true;
  const metadata = entries.sessionMetadata as Record<string, unknown> | undefined;
  const task = metadata?.subagentTask as Record<string, unknown> | undefined;
  return (
    task?.state === "completed" ||
    task?.state === "failed" ||
    task?.state === "waiting"
  );
}


function applyNodes(
  graph: SuperGraph | null,
  payload: Record<string, unknown> | null,
): SuperGraph | null {
  if (!graph || !payload) return graph;
  const rev = typeof payload.rev === "number" ? payload.rev : graph.rev;
  if (rev < graph.rev) return graph;
  if (!Array.isArray(payload.nodes) || !Array.isArray(payload.edges)) return graph;
  return {
    ...graph,
    rev,
    nodes: payload.nodes as SuperGraph["nodes"],
    edges: payload.edges as SuperGraph["edges"],
    ...(payload.phase === "planning" ||
    payload.phase === "running" ||
    payload.phase === "done" ||
    payload.phase === "stopped" ||
    payload.phase === "failed"
      ? { phase: payload.phase }
      : {}),
    ...(typeof payload.verifyNodeId === "string" || payload.verifyNodeId === null
      ? { verifyNodeId: payload.verifyNodeId }
      : {}),
    ...(Array.isArray(payload.stages) ? { stages: payload.stages as SuperGraph["stages"] } : {}),
    ...(Array.isArray(payload.artifacts)
      ? { artifacts: payload.artifacts as SuperGraph["artifacts"] }
      : {}),
    ...(Array.isArray(payload.locks) ? { locks: payload.locks as SuperGraph["locks"] } : {}),
  };
}

function mergeGraph(
  current: SuperGraph | null,
  incoming: SuperGraph,
): SuperGraph {
  return current && incoming.rev < current.rev ? current : incoming;
}

function upsertRun(runs: SuperGraph[], incoming: SuperGraph): SuperGraph[] {
  const index = runs.findIndex((run) => run.id === incoming.id);
  if (index < 0) return [...runs, incoming];
  return runs.map((run, entry) =>
    entry === index ? mergeGraph(run, incoming) : run,
  );
}

function applyNodesToRuns(
  runs: SuperGraph[],
  payload: Record<string, unknown> | null,
): SuperGraph[] {
  if (!payload) return runs;
  const graphId = typeof payload.graphId === "string" ? payload.graphId : null;
  if (!graphId) return runs.map((run) => applyNodes(run, payload) ?? run);
  return runs.map((run) =>
    run.id === graphId ? (applyNodes(run, payload) ?? run) : run,
  );
}

function pickGraph(
  runs: SuperGraph[],
  preferredId?: string | null,
): SuperGraph | null {
  return focusSuperRun(
    { sessionId: runs[0]?.sessionId ?? "", rev: 0, runs, updatedAt: "" },
    preferredId ?? undefined,
  );
}

function runsFromSnapshot(snapshot: {
  graph: SuperGraph | null;
  runs?: SuperGraph[];
}): SuperGraph[] {
  if (snapshot.runs && snapshot.runs.length > 0) return snapshot.runs;
  return snapshot.graph ? [snapshot.graph] : [];
}

function publish(entry: SuperGraphEntry, snapshot: SuperGraphState): void {
  if (entry.disposed) return;
  entry.snapshot = snapshot;
  for (const listener of [...entry.listeners]) listener();
}

function update(
  entry: SuperGraphEntry,
  change: (previous: SuperGraphState) => SuperGraphState,
): void {
  if (entry.disposed) return;
  publish(entry, change(entry.snapshot));
}

function mergeSnapshot(
  previous: SuperGraphState,
  snapshot: { graph: SuperGraph | null; runs?: SuperGraph[] },
): SuperGraphState {
  let runs = runsFromSnapshot(snapshot);
  for (const current of previous.runs) {
    const incoming = runs.find((run) => run.id === current.id);
    if (incoming) runs = upsertRun(runs, mergeGraph(current, incoming));
  }
  
  
  
  
  const focusedId = previous.graph?.id;
  const focused = pickGraph(runs, focusedId);
  const serverFocus =
    snapshot.graph && snapshot.graph.id === focusedId
      ? mergeGraph(previous.graph, snapshot.graph)
      : snapshot.graph;
  const graph = focused ?? serverFocus ?? pickGraph(runs);
  return { graph, runs, loading: false, error: null };
}

async function refreshEntry(
  sessionId: string,
  entry: SuperGraphEntry,
): Promise<void> {
  if (entry.disposed) return;
  const ticket = ++entry.revision;
  if (!entry.snapshot.graph && entry.snapshot.runs.length === 0 && !entry.snapshot.loading)
    publish(entry, { ...entry.snapshot, loading: true });
  try {
    const snapshot = await superCodingApi.getGraph(sessionId);
    if (entry.disposed || ticket !== entry.revision) return;
    publish(entry, mergeSnapshot(entry.snapshot, snapshot));
  } catch (error) {
    if (entry.disposed || ticket !== entry.revision) return;
    publish(entry, {
      ...entry.snapshot,
      loading: false,
      error: messageOf(error),
    });
  }
}


export async function refreshSuperGraph(sessionId: string): Promise<void> {
  const entry = superGraphEntries.get(sessionId);
  if (!entry || entry.disposed) return;
  await refreshEntry(sessionId, entry);
}

export function superGraphSnapshot(sessionId: string): SuperGraphState {
  return superGraphEntries.get(sessionId)?.snapshot ?? EMPTY_SUPER_GRAPH;
}

export function subscribeSuperGraph(
  sessionId: string,
  listener: () => void,
): () => void {
  let entry = superGraphEntries.get(sessionId);
  if (!entry) {
    const created: SuperGraphEntry = {
      snapshot: { graph: null, runs: [], loading: true, error: null },
      listeners: new Set(),
      revision: 0,
      debounce: null,
      release: () => {},
      disposed: false,
    };
    superGraphEntries.set(sessionId, created);
    const scheduleRefresh = () => {
      if (created.debounce) clearTimeout(created.debounce);
      created.debounce = setTimeout(() => {
        created.debounce = null;
        void refreshEntry(sessionId, created);
      }, 200);
    };
    const releaseEvents = subscribe({
      events: {
        "super.snapshot": (event) => {
          if (sessionIdFromEvent(event) !== sessionId) return;
          const payload = parseEvent(event)?.patch as
            | { graph?: SuperGraph }
            | undefined;
          if (!payload?.graph) return;
          update(created, (previous) => {
            const runs = upsertRun(previous.runs, payload.graph!);
            return {
              graph: pickGraph(runs, previous.graph?.id) ?? payload.graph!,
              runs,
              loading: false,
              error: null,
            };
          });
        },
        "super.nodes": (event) => {
          if (sessionIdFromEvent(event) !== sessionId) return;
          const payload = parseEvent(event)?.patch as
            | Record<string, unknown>
            | undefined;
          let needsSnapshot = false;
          update(created, (previous) => {
            const runs = applyNodesToRuns(previous.runs, payload ?? null);
            const graphId =
              typeof payload?.graphId === "string" ? payload.graphId : null;
            const current =
              (graphId
                ? previous.runs.find((run) => run.id === graphId)
                : previous.graph) ?? previous.graph;
            if (!current) needsSnapshot = true;
            return {
              ...previous,
              runs,
              graph:
                pickGraph(runs, previous.graph?.id) ??
                applyNodes(previous.graph, payload ?? null),
            };
          });
          if (needsSnapshot) scheduleRefresh();
        },
        "super.cleared": (event) => {
          if (sessionIdFromEvent(event) !== sessionId) return;
          const graphId = parseEvent(event)?.patch as
            | { graphId?: string }
            | undefined;
          const removed = graphId?.graphId;
          update(created, (previous) => {
            if (!removed)
              return { graph: null, runs: [], loading: false, error: null };
            const runs = previous.runs.filter((run) => run.id !== removed);
            return {
              graph: pickGraph(
                runs,
                previous.graph?.id === removed ? null : previous.graph?.id,
              ),
              runs,
              loading: false,
              error: null,
            };
          });
        },
        session_changed: (event) => {
          const changed = sessionIdFromEvent(event);
          if (changed === sessionId) {
            scheduleRefresh();
            return;
          }
          
          
          if (
            changed &&
            reportsChildProgress(event) &&
            created.snapshot.runs.some((run) =>
              run.nodes.some((node) => node.childSessionId === changed),
            )
          )
            scheduleRefresh();
        },
      },
      onConnect: scheduleRefresh,
    });
    created.release = () => {
      releaseEvents();
      if (created.debounce) {
        clearTimeout(created.debounce);
        created.debounce = null;
      }
    };
    entry = created;
    void refreshEntry(sessionId, created);
  }
  const current = entry;
  current.listeners.add(listener);
  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size > 0) return;
    current.disposed = true;
    current.release();
    if (superGraphEntries.get(sessionId) === current)
      superGraphEntries.delete(sessionId);
  };
}

export async function sendSuperCommand(
  sessionId: string,
  command: SuperCommand,
): Promise<SuperCommandResult> {
  const entry = superGraphEntries.get(sessionId);
  if (!entry || entry.disposed) return { ok: false, code: "NO_SESSION" };
  try {
    
    
    if (command.kind === "graph.clear") entry.revision += 1;
    const result = await superCodingApi.sendCommand(sessionId, command);
    if (entry.disposed) return result;
    
    if (command.kind === "graph.clear" && result.ok) {
      update(entry, (previous) => {
        if (!command.runId)
          return { graph: null, runs: [], loading: false, error: null };
        const runs = previous.runs.filter((run) => run.id !== command.runId);
        return {
          graph: pickGraph(
            runs,
            previous.graph?.id === command.runId ? null : previous.graph?.id,
          ),
          runs,
          loading: false,
          error: null,
        };
      });
      return result;
    }
    if (result.graph)
      update(entry, (previous) => {
        const runs = upsertRun(previous.runs, result.graph!);
        return {
          graph: pickGraph(runs, result.graph?.id ?? previous.graph?.id),
          runs,
          loading: false,
          error: null,
        };
      });
    return result;
  } catch (error) {
    const message = messageOf(error);
    update(entry, (previous) => ({ ...previous, error: message }));
    return { ok: false, code: "TRANSPORT", message };
  }
}
