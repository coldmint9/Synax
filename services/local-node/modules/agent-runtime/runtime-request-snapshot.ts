import type { SystemModelMessage } from "../../infrastructure/llm-runtime/contracts.js";
import type { HistoryCacheAnchor } from "../../infrastructure/llm-runtime/cache-policy.js";
import { createHash } from "node:crypto";


export interface RuntimeReminderSnapshot {
  version: 1;
  content: string;
  fingerprint: string;
  queuedInputIds: string[];
  
  historyAnchor?: HistoryCacheAnchor;
}

export function readRuntimeReminder(
  metadata?: Record<string, unknown> | null,
): RuntimeReminderSnapshot | undefined {
  const value = metadata?.runtimeReminder as
    | Partial<RuntimeReminderSnapshot>
    | undefined;
  if (
    !value ||
    value.version !== 1 ||
    typeof value.content !== "string" ||
    typeof value.fingerprint !== "string" ||
    !Array.isArray(value.queuedInputIds) ||
    !value.queuedInputIds.every((id) => typeof id === "string")
  )
    return undefined;
  return value as RuntimeReminderSnapshot;
}

export function snapshotRuntimeReminder(
  metadata: Record<string, unknown>,
  sections: string[],
  queuedInputIds: string[],
): RuntimeReminderSnapshot {
  const saved = readRuntimeReminder(metadata);
  if (saved) return saved;
  const visibleSections = sections.filter(Boolean);
  const content = visibleSections.length
    ? `<system-reminder>\n${visibleSections.join("\n")}\n</system-reminder>`
    : "";
  return {
    version: 1,
    content,
    fingerprint: createHash("sha256").update(content).digest("hex"),
    queuedInputIds: [...queuedInputIds],
  };
}


export function runtimeReminderMessage(
  reminder: Pick<RuntimeReminderSnapshot, "content">,
): SystemModelMessage {
  return { role: "system", content: reminder.content };
}
