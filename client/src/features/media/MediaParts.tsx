import { useCallback, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Clipboard, Download, FileText, Paperclip, X } from "@/shared/ui/icons";
import {
  type RuntimeAsset,
  type RuntimeContentPart,
} from "../../adapters/transport/runtimeMedia";
import {
  blur,
  ReducedMotionConfig,
  transition as motionTransition,
  useTempoTransition,
} from "../../shared/design/animateMotion";
import { openImagePreview } from "../../shared/ui/image-viewer/imagePreviewStore";
import { useImageCopyMenu } from "../../shared/ui/image-viewer/useImageCopy";
import { fitImagePlaceholder, type ImageIntrinsicSize } from "./imageIntrinsicSize";
import { MEDIA_IMAGE_BOX, MediaAttachmentSkeleton } from "./MediaAttachmentSkeleton";
import { useMediaAsset } from "./useMediaAsset";

const IMAGE_MEDIA_TYPE = /^image\/(png|jpeg|gif|webp|avif|bmp)$/;


function imageBox(size?: ImageIntrinsicSize) {
  return size
    ? fitImagePlaceholder(size, MEDIA_IMAGE_BOX)
    : { width: MEDIA_IMAGE_BOX.maxWidth, height: MEDIA_IMAGE_BOX.maxHeight };
}

const CARD =
  "group relative max-w-full rounded-xl border border-border/50 bg-surface/60 p-2 text-xs";








export function MediaAttachment({
  id,
  initialAsset,
  mediaType,
  filename,
  size,
  onRemove,
}: {
  
  id?: string;
  initialAsset?: RuntimeAsset;
  
  mediaType?: string;
  
  filename?: string;
  
  size?: ImageIntrinsicSize;
  onRemove?: () => void;
}) {
  const { asset, url, textContent, error, retry } = useMediaAsset(id, initialAsset);
  
  const label = asset?.filename ?? filename;
  const copyMenu = useImageCopyMenu(url, label ?? "图片");
  const [textOpen, setTextOpen] = useState(false);
  const fade = useTempoTransition(motionTransition.fade);
  const phase = error ? "error" : asset && url ? "ready" : "loading";

  
  
  const attachTextDialog = useCallback((node: HTMLDialogElement | null) => {
    if (node && !node.open) node.showModal();
  }, []);

  let content: ReactNode;
  if (phase === "error") {
    content = (
      <div role="alert" className="flex items-center gap-3">
        <span className="text-danger">{error}</span>
        <button type="button" className="shrink-0 rounded-md px-2 py-1 text-foreground hover:bg-background focus-visible:outline focus-visible:outline-2" onClick={retry}>重试</button>
        {onRemove && <button type="button" aria-label="移除附件" onClick={onRemove}><X size={14} /></button>}
      </div>
    );
  } else if (!asset || !url) {
    content = (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        aria-label={label ? `附件加载中：${label}` : "附件加载中"}
        data-transcript-pending="true"
      >
        <MediaAttachmentSkeleton
          mediaType={asset?.mediaType ?? mediaType}
          filename={label}
          size={size}
        />
      </div>
    );
  } else {
    const image = IMAGE_MEDIA_TYPE.test(asset.mediaType);
    const text = asset.mediaType === "text/plain";
    
    const box = image ? imageBox(size) : undefined;
    const copyText = async () => {
      if (textContent !== undefined) await navigator.clipboard.writeText(textContent);
    };
    content = (
      <div>
        {image && (
          <button
            type="button"
            onClick={() =>
              openImagePreview({
                src: url,
                alt: asset.filename,
                downloadName: asset.filename,
              })
            }
            onContextMenu={copyMenu.onContextMenu}
            onKeyDown={copyMenu.onKeyDown}
            aria-label={`查看 ${asset.filename}`}
            className="flex min-h-14 min-w-14 cursor-zoom-in items-center justify-center overflow-hidden rounded-lg"
          >
            <img
              src={url}
              alt={asset.filename}
              width={size?.width}
              height={size?.height}
              style={box ? { width: `${box.width}px`, height: `${box.height}px` } : undefined}
              className="rounded-lg object-contain"
            />
          </button>
        )}
        {asset.mediaType.startsWith("audio/") && (
          <audio
            controls
            preload="metadata"
            src={url}
            aria-label={asset.filename}
            className="h-14 w-64 max-w-full"
          />
        )}
        {asset.mediaType.startsWith("video/") && (
          <video
            controls
            preload="metadata"
            src={url}
            aria-label={asset.filename}
            className="aspect-video max-h-32 w-56 max-w-full rounded-lg bg-foreground/[0.04] object-contain"
          />
        )}
        {!image && (
          
          <div
            className={`flex h-5 items-center gap-1.5${onRemove ? " pr-6" : ""}`}
          >
            {text ? (
              <FileText
                size={13}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            ) : (
              <Paperclip
                size={13}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            )}
            {text ? (
              <button
                type="button"
                className="max-w-64 min-w-0 truncate text-left text-primary hover:underline"
                title="预览文本摘要 / Preview text summary"
                onClick={() => setTextOpen(true)}
              >
                {asset.filename}
              </button>
            ) : (
              <span className="max-w-64 min-w-0 truncate" title={asset.filename}>
                {asset.filename}
              </span>
            )}
            {asset.mediaType === "application/pdf" && (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 text-primary hover:underline"
              >
                查看 / View
              </a>
            )}
            {

}
            <span className="inline-flex w-[18px] shrink-0 items-center justify-center">
              <a
                href={url}
                download={asset.filename}
                aria-label={`下载 ${asset.filename}`}
                title="下载 / Download"
                className="rounded p-0.5 text-primary opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 group-focus-within:opacity-100"
              >
                <Download size={14} />
              </a>
            </span>
          </div>
        )}
        {textOpen && (
          <dialog
            ref={attachTextDialog}
            onClose={() => setTextOpen(false)}
            role="dialog"
            aria-modal="true"
            aria-label={asset.filename}
            className="media-preview-dialog"
            onClick={(e) => {
              if (e.target === e.currentTarget) setTextOpen(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setTextOpen(false);
            }}
          >
            <button
              autoFocus
              type="button"
              aria-label="关闭 / Close"
              className="absolute right-5 top-5 text-white"
              onClick={() => setTextOpen(false)}
            >
              <X />
            </button>
            <div className="flex max-h-[80vh] w-[min(90vw,900px)] flex-col gap-3 rounded-xl bg-background p-4 text-foreground">
              <div className="flex items-center justify-between gap-3">
                <h2 className="truncate text-sm font-medium">{asset.filename}</h2>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-surface"
                  onClick={() => void copyText()}
                  disabled={textContent === undefined}
                >
                  <Clipboard size={13} />
                  复制
                </button>
              </div>
              <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface/70 p-3 text-left text-xs leading-5">
                {textContent ?? "加载文本… / Loading text…"}
              </pre>
            </div>
          </dialog>
        )}
      </div>
    );
  }

  const removeButton = onRemove && (
    <button
      type="button"
      aria-label={label ? `移除 ${label}` : "移除附件"}
      title="移除附件 / Remove attachment"
      className="absolute right-1.5 top-1.5 z-10 inline-flex size-6 items-center justify-center rounded-full border border-border/70 bg-background/90 text-muted-foreground shadow-sm backdrop-blur-sm transition-colors hover:bg-background hover:text-foreground"
      onClick={onRemove}
    >
      <X size={13} />
    </button>
  );

  if (phase === "error")
    return (
      <ReducedMotionConfig>
        <motion.div initial={false} className={CARD}>
          {content}
          {removeButton}
        </motion.div>
      </ReducedMotionConfig>
    );

  return (
    <ReducedMotionConfig>
      <motion.div className={CARD}>
        <AnimatePresence initial={false} mode="popLayout">
          <motion.div
            key={phase}
            initial={{ opacity: 0, filter: blur.surface }}
            animate={{ opacity: 1, filter: "blur(0px)" }}
            exit={{ opacity: 0, filter: blur.surface, transition: fade }}
            transition={fade}
          >
            {content}
          </motion.div>
        </AnimatePresence>
        {removeButton}
      </motion.div>
    </ReducedMotionConfig>
  );
}

export function MediaParts({ parts }: { parts?: RuntimeContentPart[] }) {
  const media = parts?.filter((p) => p.type !== "text");
  if (!media?.length) return null;
  return (
    <div className="my-1 flex max-w-full flex-wrap gap-2">
      {media.map((p, i) => (
        <MediaAttachment key={`${p.assetId}-${i}`} id={p.assetId} />
      ))}
    </div>
  );
}
