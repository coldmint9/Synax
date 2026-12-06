import { Maximize2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { renderDiagram } from "../../lib/mermaid-renderer";
import { DiagramViewer } from "../diagram-viewer/DiagramViewer";
import { ZoomControls } from "../zoom-viewer/ZoomControls";
import {
  fitWidthSize,
  useStageFit,
  useZoomPan,
  type MediaSize,
} from "../zoom-viewer/useZoomPan";


const STAGE_PADDING = 24;








export function MermaidBlock({ code }: { code: string }) {
  const result = useMemo(() => renderDiagram(code), [code]);
  const { locale } = useLocale();
  const zh = locale === "zh";
  const [previewOpen, setPreviewOpen] = useState(false);
  const {
    zoom,
    zoomIn,
    zoomOut,
    resetZoom,
    dragging,
    stageRef,
    stageElement,
    stageProps,
    onKeyDown,
  } = useZoomPan();
  const viewport = useStageFit(stageElement, STAGE_PADDING);

  if (!result) {
    return (
      <pre className="md-mermaid-fallback">
        <code>{code}</code>
      </pre>
    );
  }

  if ("error" in result) {
    return (
      <pre className="md-mermaid-error">
        <code>{result.error}</code>
      </pre>
    );
  }

  const natural: MediaSize | undefined =
    result.width && result.height
      ? { width: result.width, height: result.height }
      : undefined;
  const size = fitWidthSize(natural, viewport?.width, zoom);

  return (
    <div className="md-mermaid" data-dragging={dragging || undefined}>
      <div className="md-mermaid__bar">
        <ZoomControls
          variant="inline"
          zoom={zoom}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onReset={resetZoom}
          resetLabel={zh ? "适应宽度" : "Fit width"}
          toolbarLabel={zh ? "图表缩放" : "Diagram zoom"}
          extra={
            <button
              type="button"
              className="zoom-control"
              onClick={() => setPreviewOpen(true)}
              aria-label={zh ? "全屏预览图表" : "Preview diagram full screen"}
              title={zh ? "全屏预览" : "Full-screen preview"}
            >
              <Maximize2 size={14} aria-hidden="true" />
            </button>
          }
        />
      </div>
      <div
        ref={stageRef}
        className="md-mermaid__stage"
        role="group"
        aria-label={zh ? "图表" : "Diagram"}
        tabIndex={0}
        data-zoomed={zoom > 1 || undefined}
        {...stageProps}
        onKeyDown={onKeyDown}
      >
        <div
          className="md-mermaid__content"
          data-sized={size ? "" : undefined}
          style={size ? { width: size.width, height: size.height } : undefined}
          dangerouslySetInnerHTML={{ __html: result.svg }}
        />
      </div>
      {previewOpen && (
        <DiagramViewer
          svg={result.svg}
          width={result.width}
          height={result.height}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </div>
  );
}
