import { Minus, Plus, RotateCcw, X } from "@/shared/ui/icons";
import type { ReactNode } from "react";
import { useLocale } from "../../hooks/useLocale";
import { MAX_ZOOM, MIN_ZOOM } from "./useZoomPan";
import "./zoomViewer.css";

export interface ZoomControlsProps {
  zoom: number;
  
  variant?: "overlay" | "inline";
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  
  resetLabel?: string;
  toolbarLabel?: string;
  
  extra?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  autoFocusClose?: boolean;
}

export function ZoomControls({
  zoom,
  variant = "overlay",
  onZoomIn,
  onZoomOut,
  onReset,
  resetLabel,
  toolbarLabel,
  extra,
  onClose,
  closeLabel,
  autoFocusClose = false,
}: ZoomControlsProps) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const fitLabel = resetLabel ?? (zh ? "适应窗口" : "Fit to window");

  return (
    <div
      className={`zoom-controls zoom-controls--${variant}`}
      role="toolbar"
      aria-label={toolbarLabel ?? (zh ? "缩放" : "Zoom")}
    >
      <button
        type="button"
        className="zoom-control"
        onClick={onZoomOut}
        disabled={zoom <= MIN_ZOOM}
        aria-label={zh ? "缩小" : "Zoom out"}
        title={zh ? "缩小 (-)" : "Zoom out (-)"}
      >
        <Minus size={15} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="zoom-control zoom-control--value"
        onClick={onReset}
        title={zh ? "当前缩放（点击适应）" : "Current zoom (click to fit)"}
      >
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        className="zoom-control"
        onClick={onZoomIn}
        disabled={zoom >= MAX_ZOOM}
        aria-label={zh ? "放大" : "Zoom in"}
        title={zh ? "放大 (+)" : "Zoom in (+)"}
      >
        <Plus size={15} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="zoom-control"
        onClick={onReset}
        disabled={zoom === 1}
        aria-label={fitLabel}
        title={`${fitLabel} (0)`}
      >
        <RotateCcw size={14} aria-hidden="true" />
      </button>
      {extra}
      {onClose && (
        <button
          autoFocus={autoFocusClose}
          type="button"
          className="zoom-control"
          onClick={onClose}
          aria-label={closeLabel ?? (zh ? "关闭预览" : "Close preview")}
          title={zh ? "关闭 (Esc)" : "Close (Esc)"}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
