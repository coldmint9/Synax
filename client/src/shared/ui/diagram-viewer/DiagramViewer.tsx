import { useLocale } from "../../hooks/useLocale";
import { fitBoxSize, type MediaSize } from "../zoom-viewer/useZoomPan";
import { ZoomViewer } from "../zoom-viewer/ZoomViewer";
import "./diagramViewer.css";

export interface DiagramViewerProps {
  
  svg: string;
  
  width?: number;
  height?: number;
  title?: string;
  closeLabel?: string;
  onClose: () => void;
}







export function DiagramViewer({
  svg,
  width,
  height,
  title,
  closeLabel,
  onClose,
}: DiagramViewerProps) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const heading = title ?? (zh ? "图表" : "Diagram");
  const natural: MediaSize | undefined =
    width && height && width > 0 && height > 0 ? { width, height } : undefined;

  return (
    <ZoomViewer
      title={heading}
      label={title}
      closeLabel={closeLabel ?? (zh ? "关闭图表预览" : "Close diagram preview")}
      onClose={onClose}
    >
      {({ zoom, viewport }) => {
        const size = fitBoxSize(natural, viewport, zoom);
        return (
          <div
            className="diagram-viewer-paper"
            data-sized={size ? "" : undefined}
            style={size ? { width: size.width, height: size.height } : undefined}
          >
            <div
              className="diagram-viewer-svg"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        );
      }}
    </ZoomViewer>
  );
}
