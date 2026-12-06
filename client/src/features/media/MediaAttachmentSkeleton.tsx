import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { getMediaAttachmentKind, type MediaAttachmentKind } from "./mediaAttachmentKind";
import {
  fitImagePlaceholder,
  type ImageIntrinsicSize,
} from "./imageIntrinsicSize";


export const MEDIA_IMAGE_BOX = { maxWidth: 224, maxHeight: 128 };

const bar = "rounded-full bg-foreground/[0.1]";








export function MediaAttachmentSkeleton({
  mediaType,
  filename,
  size,
}: {
  mediaType?: string;
  filename?: string;
  
  size?: ImageIntrinsicSize;
}) {
  const kind = getMediaAttachmentKind(mediaType, filename);
  
  const image =
    kind === "image"
      ? size
        ? fitImagePlaceholder(size, MEDIA_IMAGE_BOX)
        : { width: MEDIA_IMAGE_BOX.maxWidth, height: MEDIA_IMAGE_BOX.maxHeight }
      : undefined;
  const spinner = image ? Math.max(12, Math.min(20, Math.round(Math.min(image.width, image.height) * 0.3))) : 16;

  if (kind === "image")
    return (
      <div
        data-attachment-kind={kind}
        aria-hidden="true"
        style={image ? { width: `${image.width}px`, height: `${image.height}px` } : undefined}
        
        className={`relative flex min-h-14 min-w-14 items-center justify-center overflow-hidden rounded-lg bg-foreground/[0.04] ${
          image ? "" : "h-32 w-56"
        }`}
      >
        <LoadingIcon size={spinner} className="text-muted-foreground" />
      </div>
    );

  if (kind === "video")
    return (
      <div
        data-attachment-kind={kind}
        aria-hidden="true"
        className="relative flex aspect-video w-56 max-w-full items-center justify-center overflow-hidden rounded-lg bg-foreground/[0.04]"
      >
        <LoadingIcon size={16} className="text-muted-foreground" />
      </div>
    );

  if (kind === "audio")
    return (
      <div data-attachment-kind={kind} aria-hidden="true" className="flex w-64 max-w-full flex-col gap-1">
        <div className="flex h-14 items-center gap-2 rounded-lg bg-foreground/[0.04] px-2">
          <LoadingIcon size={14} className="text-muted-foreground" />
          <span className={`h-1 flex-1 ${bar}`} />
        </div>
        <div className="flex h-4 items-center gap-2">
          <span className={`h-2 w-24 ${bar}`} />
          <span className={`h-2 w-8 ${bar}`} />
        </div>
      </div>
    );

  return (
    <div data-attachment-kind={kind} aria-hidden="true" className="flex h-5 items-center gap-2">
      <LoadingIcon size={12} className="text-muted-foreground" />
      <span className={`h-2 w-24 ${bar}`} />
      <span className={`h-2 w-6 ${bar}`} />
    </div>
  );
}
