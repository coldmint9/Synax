import { Copy, Download } from "@/shared/ui/icons";
import { useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { fitBoxSize, type MediaSize } from "../zoom-viewer/useZoomPan";
import { ZoomViewer } from "../zoom-viewer/ZoomViewer";
import { useImageCopier, useImageCopyMenu, useImageCopyShortcut } from "./useImageCopy";
import "./imageViewer.css";

export interface ImageViewerProps {
  src: string;
  alt?: string;
  title?: string;
  
  downloadName?: string;
  closeLabel?: string;
  onClose: () => void;
}


function copyShortcut(): string {
  return typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘C"
    : "Ctrl+C";
}









export function ImageViewer({
  src,
  alt = "",
  title,
  downloadName,
  closeLabel,
  onClose,
}: ImageViewerProps) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const [natural, setNatural] = useState<MediaSize>();
  const label = alt || title || (zh ? "图片预览" : "Image preview");
  const copyImage = useImageCopier();
  const imageMenu = useImageCopyMenu(src, label);
  useImageCopyShortcut(src);

  return (
    <ZoomViewer
      title={label}
      wheelZoom
      entrance="fade"
      closeLabel={
        closeLabel ?? (zh ? "关闭图片预览" : "Close image preview")
      }
      onClose={onClose}
      extraControls={
        <>
          <button
            type="button"
            className="zoom-control"
            onClick={() => void copyImage(src)}
            aria-label={zh ? "复制图片" : "Copy image"}
            title={`${zh ? "复制图片" : "Copy image"} (${copyShortcut()})`}
          >
            <Copy size={15} aria-hidden="true" />
          </button>
          {downloadName ? (
            <a
              className="zoom-control"
              href={src}
              download={downloadName}
              aria-label={zh ? `下载 ${downloadName}` : `Download ${downloadName}`}
              title={zh ? "下载" : "Download"}
            >
              <Download size={15} aria-hidden="true" />
            </a>
          ) : null}
        </>
      }
    >
      {({ zoom, viewport }) => {
        const size = fitBoxSize(natural, viewport, zoom);
        return (
          <img
            className="image-viewer-image"
            src={src}
            alt={alt}
            style={size ? { width: size.width, height: size.height } : undefined}
            draggable={false}
            onContextMenu={imageMenu.onContextMenu}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget;
              if (naturalWidth > 0 && naturalHeight > 0)
                setNatural({ width: naturalWidth, height: naturalHeight });
            }}
          />
        );
      }}
    </ZoomViewer>
  );
}
