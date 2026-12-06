import { useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { InteractiveFrame } from "../../shared/interactive";
import { VisualizationLoading } from "./VisualizationLoading";
import { VisualizationViewer } from "./VisualizationViewer";
import "./visualizations.css";
import type { AgentRuntimeMessage } from "../../adapters/transport/agentRuntime";

export interface InlineVisualizationReference {
  id: string;
  html?: string;
  title?: string;
  mode?: "wide";
  error?: string;
  
  historyMessage?: AgentRuntimeMessage;
}

export function InlineVisualization({
  visualization,
  defaultCollapsed = false,
}: {
  visualization: InlineVisualizationReference;
  
  defaultCollapsed?: boolean;
}) {
  return (
    <VisualizationInstance
      key={visualization.id}
      visualization={visualization}
      defaultCollapsed={defaultCollapsed}
    />
  );
}


export function VisualizationPlaceholder({
  id,
  title,
  onExpand,
}: {
  id?: string;
  title: string;
  onExpand: () => void;
}) {
  return (
    <div
      className="inline-visualization"
      data-visualization-id={id}
      data-collapsed="true"
    >
      <button
        type="button"
        className="inline-visualization__collapsed"
        onClick={onExpand}
        aria-label={`展开预览：${title}`}
        title="展开预览"
      >
        <span className="inline-visualization__collapsed-thumb" aria-hidden="true">
          <span className="inline-visualization__collapsed-art" />
        </span>
        <span className="inline-visualization__collapsed-text">
          <span className="inline-visualization__collapsed-title">{title}</span>
          <span className="inline-visualization__collapsed-hint">
            已折叠 · 点击展开
          </span>
        </span>
      </button>
    </div>
  );
}


function VisualizationInstance({
  visualization,
  defaultCollapsed,
}: {
  visualization: InlineVisualizationReference;
  defaultCollapsed: boolean;
}) {
  const [error, setError] = useState(visualization.error ?? "");
  const [ready, setReady] = useState(false);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [overridden, setOverridden] = useState(false);
  const [trackedDefaultCollapsed, setTrackedDefaultCollapsed] = useState(defaultCollapsed);
  const [viewing, setViewing] = useState(false);
  const { id, html, title, mode } = visualization;
  
  const missing = !html && !error;
  const failed = Boolean(error) || missing;
  const label = title || "交互预览";

  
  
  if (trackedDefaultCollapsed !== defaultCollapsed) {
    setTrackedDefaultCollapsed(defaultCollapsed);
    if (!overridden) setCollapsed(defaultCollapsed);
  }

  
  if (collapsed) {
    return (
      <VisualizationPlaceholder
        id={id}
        title={label}
        onExpand={() => {
          setOverridden(true);
          setCollapsed(false);
        }}
      />
    );
  }

  return (
    <div
      className="inline-visualization"
      data-visualization-id={id}
      data-mode={mode}
      aria-busy={!ready && !failed}
    >
      {failed ? (
        <div className="inline-visualization__error" data-error-toast="off" role="alert">
          <strong>预览不可用</strong>
          <span>{error || "预览内容缺失，请让助手重新生成。"}</span>
        </div>
      ) : (
        <div className="inline-visualization__surface">
          <InteractiveFrame
            id={id}
            html={html!}
            title={label}
            className="inline-visualization__frame-host"
            onReady={() => setReady(true)}
            onError={setError}
          />
          <VisualizationLoading compact exiting={ready} />
          <div
            className="inline-visualization__controls"
            role="group"
            aria-label="预览操作"
          >
            <button
              type="button"
              className="inline-visualization__control"
              onClick={() => {
                setOverridden(true);
                setCollapsed(true);
              }}
              aria-label="折叠预览"
              title="折叠预览"
            >
              <Minimize2 size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="inline-visualization__control"
              onClick={() => setViewing(true)}
              aria-label="在查看器中打开预览"
              title="在查看器中打开"
            >
              <Maximize2 size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      {viewing && (
        <VisualizationViewer
          visualization={{
            id,
            html: html!,
            title: label,
            ...(mode ? { mode } : {}),
          }}
          onClose={() => setViewing(false)}
        />
      )}
    </div>
  );
}
