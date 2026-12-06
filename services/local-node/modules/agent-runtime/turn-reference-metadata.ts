import type { TurnReference } from "./turn-reference-state.js";


const MAX_REFERENCES = 20;
const MAX_ID_LENGTH = 1024;
const MAX_LABEL_LENGTH = 256;
const REFERENCE_KINDS = new Set<TurnReference["kind"]>([
  "skill",
  "mcp",
  "file",
  "subagent",
]);












export function storedTurnReferences(value: unknown): TurnReference[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const kept: TurnReference[] = [];
  for (const entry of value) {
    if (kept.length >= MAX_REFERENCES) break;
    if (!entry || typeof entry !== "object") continue;
    const { kind, id, label } = entry as {
      kind?: unknown;
      id?: unknown;
      label?: unknown;
    };
    if (
      typeof kind !== "string" ||
      !REFERENCE_KINDS.has(kind as TurnReference["kind"])
    )
      continue;
    if (typeof id !== "string" || !id || id.length > MAX_ID_LENGTH) continue;
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({
      kind: kind as TurnReference["kind"],
      id,
      ...(typeof label === "string" && label && label.length <= MAX_LABEL_LENGTH
        ? { label }
        : {}),
    });
  }
  return kept;
}
