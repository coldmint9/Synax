import {
  Dialog,
  DialogBackdrop,
  DialogTitle,
} from "@headlessui/react";
import type { ReactNode } from "react";
import {
  ModalMotionPanel,
  type ModalPanelEntrance,
} from "../ui/ModalMotion";
import { useStageFit, useZoomPan, type MediaSize } from "./useZoomPan";
import { ZoomControls } from "./ZoomControls";
import "./zoomViewer.css";

export interface ZoomViewerStageArgs {
  zoom: number;
  viewport?: MediaSize;
}

export interface ZoomViewerProps {
  
  title: string;
  label?: string;
  closeLabel?: string;
  resetLabel?: string;
  
  extraControls?: ReactNode;
  
  wheelZoom?: boolean;
  
  entrance?: ModalPanelEntrance;
  onClose: () => void;
  
  children: (args: ZoomViewerStageArgs) => ReactNode;
}










export function ZoomViewer({
  title,
  label,
  closeLabel,
  resetLabel,
  extraControls,
  wheelZoom = false,
  entrance,
  onClose,
  children,
}: ZoomViewerProps) {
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
  } = useZoomPan({ wheelZoom });
  const viewport = useStageFit(stageElement);

  return (
    <Dialog open onClose={onClose} className="zoom-viewer-root">
      <DialogBackdrop className="zoom-viewer-backdrop" />
      <ModalMotionPanel
        entrance={entrance}
        className="zoom-viewer-panel"
        data-dragging={dragging || undefined}
        onKeyDown={onKeyDown}
      >
        <DialogTitle className="sr-only">{label ?? title}</DialogTitle>
        <div className="zoom-viewer-toolbar">
          <span className="zoom-viewer-title" title={label ?? title}>
            {title}
          </span>
          <ZoomControls
            zoom={zoom}
            onZoomIn={zoomIn}
            onZoomOut={zoomOut}
            onReset={resetZoom}
            resetLabel={resetLabel}
            closeLabel={closeLabel}
            onClose={onClose}
            autoFocusClose
            extra={extraControls}
          />
        </div>
        <div
          ref={stageRef}
          className="zoom-viewer-stage"
          data-zoomed={zoom > 1 || undefined}
          {...stageProps}
          onClick={(event) => {
            if (zoom === 1 && event.target === event.currentTarget) onClose();
          }}
        >
          {children({ zoom, viewport })}
        </div>
      </ModalMotionPanel>
    </Dialog>
  );
}
