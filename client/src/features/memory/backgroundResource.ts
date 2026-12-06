import type { BackgroundListItem, BackgroundProposal } from "../../../../packages/memory/src/background-contracts";
import { memoryApi } from "../../adapters/transport/memory";
import { useShellStore } from "../../shared/state/shellStore";

export type BackgroundSnapshot =
  | { kind: "ready"; entries: BackgroundListItem[]; proposals: BackgroundProposal[] }
  | { kind: "disabled" }
  | { kind: "error" };

export interface BackgroundResource {
  projectId: string;
  revision: number;
  result: Promise<BackgroundSnapshot>;
}

async function load(projectId: string): Promise<BackgroundSnapshot> {
  try {
    const [catalog, pending] = await Promise.all([
      memoryApi.background.list(projectId),
      memoryApi.background.pending(projectId),
    ]);
    if (!catalog.enabled || !pending.enabled) return { kind: "disabled" };
    if (catalog.value.items.some((entry) => entry.projectId !== projectId)
      || pending.value.items.some((proposal) => proposal.projectId !== projectId)) {
      return { kind: "error" };
    }
    return { kind: "ready", entries: catalog.value.items, proposals: pending.value.items };
  } catch {
    return { kind: "error" };
  }
}


export function createBackgroundRoute(linkedProjectId: string | null) {
  let active = Boolean(linkedProjectId);
  let revision = 0;
  let resource: BackgroundResource | null = null;
  const listeners = new Set<() => void>();

  const projectId = () => linkedProjectId ?? useShellStore.getState().currentProjectId;
  const refresh = (expectedProjectId = projectId()) => {
    if (!active || listeners.size === 0 || expectedProjectId !== projectId()) return;
    resource = expectedProjectId
      ? { projectId: expectedProjectId, revision: ++revision, result: load(expectedProjectId) }
      : null;
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => resource,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (active && !resource) refresh();
      const unsubscribe = useShellStore.subscribe((next, previous) => {
        if (!linkedProjectId && next.currentProjectId !== previous.currentProjectId) refresh();
      });
      return () => {
        unsubscribe();
        listeners.delete(listener);
      };
    },
    activate(next: boolean) {
      if (active === next) return;
      active = next;
      if (active) refresh();
    },
    refresh,
  };
}
