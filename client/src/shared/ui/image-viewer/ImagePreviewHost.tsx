import { useImagePreviewStore } from "./imagePreviewStore";
import { ImageViewer } from "./ImageViewer";







export function ImagePreviewHost() {
  const preview = useImagePreviewStore((state) => state.preview);
  const close = useImagePreviewStore((state) => state.close);
  if (!preview) return null;
  return (
    <ImageViewer
      
      key={preview.src}
      src={preview.src}
      alt={preview.alt}
      title={preview.title}
      downloadName={preview.downloadName}
      onClose={close}
    />
  );
}
