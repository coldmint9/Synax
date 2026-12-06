import { useRef, useState, useSyncExternalStore } from "react";
import { secondSnapshot, subscribeSecond } from "../../shared/core/secondClock";






export function formatRunDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m${total % 60}s`;
  return `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}










export function ActivityRunClock({
  startedAt,
  running,
}: {
  
  startedAt: number | null;
  running: boolean;
}) {
  const mountedAt = useRef(Date.now());
  const start = startedAt ?? mountedAt.current;
  return (
    <span className="session-process-duration" data-testid="session-process-duration">
      {running ? <LiveRunClock start={start} /> : <StoppedRunClock start={start} />}
    </span>
  );
}

function LiveRunClock({ start }: { start: number }) {
  const now = useSyncExternalStore(subscribeSecond, secondSnapshot, secondSnapshot);
  return <>{formatRunDuration(now - start)}</>;
}

function StoppedRunClock({ start }: { start: number }) {
  
  
  const [stoppedAt] = useState(() => Date.now());
  return <>{formatRunDuration(stoppedAt - start)}</>;
}
