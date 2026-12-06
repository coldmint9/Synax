




export function ChangedLinesStat({
  additions,
  deletions,
  title,
}: {
  additions: number;
  deletions: number;
  title?: string;
}) {
  if (additions <= 0 && deletions <= 0) return null;
  return (
    <span className="ws-row-diff ws-mono" title={title}>
      {additions > 0 && <span className="text-success">+{additions}</span>}
      {deletions > 0 && <span className="text-danger">-{deletions}</span>}
    </span>
  );
}
