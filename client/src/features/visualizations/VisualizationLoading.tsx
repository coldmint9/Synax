import { useCallback, useState } from "react";
import { reducedMotion } from "../../shared/design/motion";
import "./visualizations.css";


const CLEAR_DELAY_MS = 200;

const CLEAR_DURATION_MS = 260;

















export function VisualizationLoading({
  compact = false,
  exiting = false,
  label = "正在生成交互预览",
}: {
  compact?: boolean;
  
  exiting?: boolean;
  
  label?: string;
}) {
  const [lifted, setLifted] = useState(false);
  const [trackedExiting, setTrackedExiting] = useState(exiting);

  
  if (trackedExiting !== exiting) {
    setTrackedExiting(exiting);
    if (!exiting) setLifted(false);
  }

  
  
  const attachPane = useCallback(
    (pane: HTMLDivElement | null) => {
      if (!pane || !exiting) return undefined;
      if (reducedMotion()) {
        setLifted(true);
        return undefined;
      }
      const timer = window.setTimeout(
        () => setLifted(true),
        CLEAR_DELAY_MS + CLEAR_DURATION_MS,
      );
      return () => window.clearTimeout(timer);
    },
    [exiting],
  );

  if (lifted) return null;

  return (
    <div
      ref={attachPane}
      className={`visualization-loading${compact ? " visualization-loading--compact" : ""}`}
      role={exiting ? undefined : "status"}
      aria-label={exiting ? undefined : label}
      aria-hidden={exiting || undefined}
      data-exiting={exiting ? "true" : undefined}
    >
      <span className="visualization-loading__bloom" aria-hidden="true" />
      <div className="visualization-loading__focus">
        <div className="visualization-loading__ghost" aria-hidden="true">
          <span className="visualization-loading__ghost-plate" />
          <span className="visualization-loading__ghost-line" />
          <span className="visualization-loading__ghost-line" />
        </div>
        <span className="visualization-loading__status">
          <span className="visualization-loading__pulse" aria-hidden="true" />
          {label}
        </span>
      </div>
      <span className="visualization-loading__sheen" aria-hidden="true" />
    </div>
  );
}
