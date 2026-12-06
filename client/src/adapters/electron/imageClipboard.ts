









interface DesktopImageClipboardApi {
  copyImageToClipboard?: (bytes: ArrayBuffer) => Promise<boolean>;
}


const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

function desktopApi(): DesktopImageClipboardApi | undefined {
  return (window as Window & { electronAPI?: DesktopImageClipboardApi })
    .electronAPI;
}


async function toPng(source: Blob): Promise<Blob | null> {
  if (source.type === "image/png") return source;
  try {
    const bitmap = await createImageBitmap(source);
    try {
      if (!bitmap.width || !bitmap.height) return null;
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(bitmap, 0, 0);
      return await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
    } finally {
      bitmap.close();
    }
  } catch {
    
    return null;
  }
}








export async function copyImageToClipboard(src: string): Promise<boolean> {
  if (!src) return false;

  let source: Blob;
  try {
    const response = await fetch(src);
    if (!response.ok) return false;
    source = await response.blob();
  } catch {
    return false;
  }
  if (!source.size || source.size > MAX_IMAGE_BYTES) return false;

  const png = await toPng(source);
  if (!png) return false;

  const desktop = desktopApi()?.copyImageToClipboard;
  if (desktop) {
    try {
      if (await desktop(await png.arrayBuffer())) return true;
    } catch {
      
    }
  }

  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": png }),
      ]);
      return true;
    } catch {
      
    }
  }

  return false;
}
