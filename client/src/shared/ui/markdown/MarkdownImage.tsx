import { useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { useImageCopyMenu } from "../image-viewer/useImageCopy";
import { openImagePreview } from "../image-viewer/imagePreviewStore";

interface Props {
  src?: string;
  alt?: string;
  title?: string;
  
  width?: number;
  height?: number;
}

export function MarkdownImage({ src, alt = "", title, width, height }: Props) {
  const { locale } = useLocale();
  const [failedSrc, setFailedSrc] = useState<string>();
  const failed = failedSrc === src;
  const copyMenu = useImageCopyMenu(
    failed ? undefined : src,
    alt || title || (locale === "zh" ? "图片" : "Image"),
  );

  if (!src) return null;
  const preview = src;

  return (
    <button
      type="button"
      className={`markdown-image-trigger${failed ? " markdown-image-trigger--error" : ""}`}
      aria-label={failed ? `图片加载失败${alt ? `：${alt}` : ""}` : alt ? `放大图片：${alt}` : "放大图片"}
      title={title ?? (alt || "点击放大图片")}
      disabled={failed}
      
      onClick={() => openImagePreview({ src: preview, alt, title })}
      onContextMenu={copyMenu.onContextMenu}
      onKeyDown={copyMenu.onKeyDown}
    >
      <img
        src={preview}
        alt={alt}
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
        className="markdown-image"
        onLoad={() => setFailedSrc(undefined)}
        onError={() => setFailedSrc(preview)}
      />
      {failed && <span className="markdown-image-error" role="status">图片加载失败{alt ? `：${alt}` : ""}</span>}
    </button>
  );
}
