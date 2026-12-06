
















export const DEFAULT_RETIRE_DAYS = 14;


const TERMINAL_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "stopped",
  "archived",
]);

export interface SessionRetirementFacts {
  updatedAt?: string | null;
  archivedAt?: string | null;
  deletedAt?: string | null;
  status?: string | null;
}

export interface RetirementDecision {
  retire: boolean;
  
  reason: "deleted" | "archived" | "idle" | "active" | "recent";
}

export function decideSessionRetirement(
  facts: SessionRetirementFacts,
  options: { retireDays?: number; now?: number } = {},
): RetirementDecision {
  if (facts.deletedAt) return { retire: true, reason: "deleted" };
  if (facts.archivedAt) return { retire: true, reason: "archived" };

  const retireDays = options.retireDays ?? DEFAULT_RETIRE_DAYS;
  const now = options.now ?? Date.now();
  const updated = facts.updatedAt ? Date.parse(facts.updatedAt) : Number.NaN;
  
  if (!Number.isFinite(updated)) return { retire: false, reason: "active" };

  if (!TERMINAL_STATUSES.has(String(facts.status ?? "").toLowerCase()))
    return { retire: false, reason: "active" };

  const ageMs = now - updated;
  if (ageMs < retireDays * 86_400_000) return { retire: false, reason: "recent" };
  return { retire: true, reason: "idle" };
}
