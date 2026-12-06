import { LoaderCircle } from "@/shared/ui/icons";
import { ImageOff } from "lucide-react";
import { useLocale } from "../../shared/hooks/useLocale";
import { useImageCopyMenu } from "../../shared/ui/image-viewer/useImageCopy";
import { openImagePreview } from "../../shared/ui/image-viewer/imagePreviewStore";
import { useMediaAsset } from "./useMediaAsset";
import "./mediaThumbnail.css";

interface Props {
  assetId: string;
  
  alt?: string;
}









export function MediaThumbnail({ assetId, alt }: Props) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const { asset, url, error, retry } = useMediaAsset(assetId);
  const label = asset?.filename ?? alt ?? (zh ? "图片" : "Image");
  const copyMenu = useImageCopyMenu(url, label);

  if (error) {
    return (
      <button
        type="button"
        className="bui-media-thumb bui-media-thumb--error"
        title={zh ? `图片加载失败：${label}（点击重试）` : `Image failed to load: ${label} (click to retry)`}
        aria-label={zh ? `图片加载失败：${label}` : `Image failed to load: ${label}`}
        onClick={retry}
      >
        <ImageOff size={16} aria-hidden="true" />
      </button>
    );
  }

  return (
    <button
      type="button"
      className="bui-media-thumb"
      title={label}
      aria-label={zh ? `查看图片：${label}` : `View image: ${label}`}
      disabled={!url}
      onClick={() => {
        if (url) openImagePreview({ src: url, alt: label, downloadName: asset?.filename });
      }}
      onContextMenu={copyMenu.onContextMenu}
      onKeyDown={copyMenu.onKeyDown}
    >
      {url ? (
        <img src={url} alt={label} loading="lazy" decoding="async" />
      ) : (
        <LoaderCircle size={15} className="bui-media-thumb-spinner" aria-hidden="true" />
      )}
    </button>
  );
}
