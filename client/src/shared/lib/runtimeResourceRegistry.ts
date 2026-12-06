













const MAX_TRACKED_RESOURCES = 512

const pendingRemovals = new Set<string>()
const removedResources = new Set<string>()


function remember(set: Set<string>, id: string): void {
  set.delete(id)
  set.add(id)
  while (set.size > MAX_TRACKED_RESOURCES) {
    const oldest = set.values().next().value
    if (oldest === undefined) break
    set.delete(oldest)
  }
}

export function markRuntimeResourcePendingRemoval(id: string): void {
  remember(pendingRemovals, id)
}

export function clearRuntimeResourcePendingRemoval(id: string): void {
  pendingRemovals.delete(id)
}

export function isRuntimeResourcePendingRemoval(id: string): boolean {
  return pendingRemovals.has(id)
}

export function markRuntimeResourcesRemoved(ids: Iterable<string>): void {
  for (const id of ids) {
    pendingRemovals.delete(id)
    remember(removedResources, id)
  }
}

export function isRuntimeResourceRemoved(id: string): boolean {
  return removedResources.has(id)
}

export function markRuntimeResourcesRestored(ids: Iterable<string>): void {
  for (const id of ids) {
    pendingRemovals.delete(id)
    removedResources.delete(id)
  }
}


export function isRuntimeResourceGone(id: string): boolean {
  return removedResources.has(id) || pendingRemovals.has(id)
}

export function resetRuntimeResourceRegistryForTests(): void {
  pendingRemovals.clear()
  removedResources.clear()
}
