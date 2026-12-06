







export function ActivityLiveLine({ text }: { text: string }) {
  return (
    <span className="session-process-line" aria-hidden="true">
      <span className="session-process-line-track">{text}</span>
    </span>
  );
}
