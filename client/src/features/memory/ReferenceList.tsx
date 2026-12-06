export interface MemoryReferences {
  sessionId?: string | null;
  runId?: string | null;
  stepId?: string | null;
}


export function shortReference(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

function referenceParts(
  references: MemoryReferences | null,
): { key: string; id: string }[] {
  if (!references) return [];
  const parts: { key: string; id: string }[] = [];
  if (references.sessionId)
    parts.push({ key: "session", id: references.sessionId });
  if (references.runId) parts.push({ key: "run", id: references.runId });
  if (references.stepId) parts.push({ key: "step", id: references.stepId });
  return parts;
}


export function ReferenceList({
  label,
  emptyLabel,
  references,
}: {
  label: string;
  emptyLabel: string;
  references: MemoryReferences | null;
}) {
  const parts = referenceParts(references);
  return (
    <p className="memory-evidence">
      <span className="memory-evidence__label">{label}</span>
      {parts.length ? (
        <span className="memory-evidence__values">
          {parts.map((part) => (
            <code key={part.key} title={part.id}>
              {part.key}:{shortReference(part.id)}
            </code>
          ))}
        </span>
      ) : (
        <span className="memory-evidence__empty">{emptyLabel}</span>
      )}
    </p>
  );
}
