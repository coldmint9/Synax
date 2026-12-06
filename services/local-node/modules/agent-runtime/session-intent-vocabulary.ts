import { agentRuntimeStore } from "./session-store.js";
import { normalizeIntentCategory } from "./session-classification.js";


export const MAX_PROMPT_LABELS = 20;

interface IntentLabelUsage {
  label: string;
  uses: number;
  lastUsedAt: string;
}








export function rankIntentLabels(
  entries: Array<{ label: string; updatedAt: string }>,
  limit = MAX_PROMPT_LABELS,
): string[] {
  const usage = new Map<string, IntentLabelUsage>();
  for (const entry of entries) {
    const label = normalizeIntentCategory(entry.label);
    if (!label) continue;
    const known = usage.get(label);
    if (!known) {
      usage.set(label, { label, uses: 1, lastUsedAt: entry.updatedAt });
      continue;
    }
    known.uses += 1;
    if (entry.updatedAt > known.lastUsedAt) known.lastUsedAt = entry.updatedAt;
  }
  return [...usage.values()]
    .sort(
      (a, b) =>
        b.uses - a.uses ||
        b.lastUsedAt.localeCompare(a.lastUsedAt) ||
        a.label.localeCompare(b.label),
    )
    .slice(0, limit)
    .map((entry) => entry.label);
}








export function listWorkspaceIntentLabels(
  projectId: string,
  limit = MAX_PROMPT_LABELS,
): string[] {
  if (!projectId) return [];
  const entries: Array<{ label: string; updatedAt: string }> = [];
  try {
    for (const session of agentRuntimeStore.listSessions({
      projectId,
      limit: Infinity,
    })) {
      const label = session.sessionMetadata?.intentCategory;
      if (typeof label === "string")
        entries.push({ label, updatedAt: session.updatedAt });
    }
  } catch {
    
    return [];
  }
  return rankIntentLabels(entries, limit);
}

function labelKey(label: string): string {
  return normalizeIntentCategory(label)?.toLocaleLowerCase().replace(/\s+/g, "") ??
    "";
}








export function reuseKnownIntentLabel(
  label: string,
  knownLabels: string[],
): string {
  const key = labelKey(label);
  if (!key) return label;
  return knownLabels.find((candidate) => labelKey(candidate) === key) ?? label;
}
