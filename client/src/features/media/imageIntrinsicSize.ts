
export interface ImageIntrinsicSize {
  width: number;
  height: number;
}


export interface ImagePlaceholderBox {
  maxWidth: number;
  maxHeight: number;
}








export function readImageIntrinsicSize(
  file: File,
): Promise<ImageIntrinsicSize | undefined> {
  if (
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function" ||
    typeof Image === "undefined"
  )
    return Promise.resolve(undefined);

  const objectUrl = URL.createObjectURL(file);
  return new Promise<ImageIntrinsicSize | undefined>((resolve) => {
    const image = new Image();
    image.onload = () => {
      const { naturalWidth, naturalHeight } = image;
      resolve(
        naturalWidth > 0 && naturalHeight > 0
          ? { width: naturalWidth, height: naturalHeight }
          : undefined,
      );
    };
    image.onerror = () => resolve(undefined);
    image.src = objectUrl;
  }).finally(() => URL.revokeObjectURL(objectUrl));
}







export function fitImagePlaceholder(
  size: ImageIntrinsicSize,
  box: ImagePlaceholderBox,
): ImageIntrinsicSize {
  const { width, height } = size;
  if (!(width > 0) || !(height > 0))
    return { width: box.maxWidth, height: box.maxHeight };

  const scale = Math.min(1, box.maxWidth / width, box.maxHeight / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
