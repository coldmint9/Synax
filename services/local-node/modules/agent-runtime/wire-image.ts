import { decodeHeicToJpeg, isHeicImage } from "./image-input/heic-image.js";














const MAX_EDGE = 1568;

const JPEG_QUALITY = 80;

const SKIP_BELOW_BYTES = 128 * 1024;


const CACHE_LIMIT = 128;

const cache = new Map<string, { bytes: Uint8Array; mediaType: string }>();

export interface WireImage {
  bytes: Uint8Array;
  mediaType: string;
}

type CanvasModule = typeof import("@napi-rs/canvas");
let canvasModule: Promise<CanvasModule | null> | undefined;

function loadCanvas(): Promise<CanvasModule | null> {
  canvasModule ??= import("@napi-rs/canvas").catch(() => null);
  return canvasModule;
}


function encodable(mediaType: string): boolean {
  return (
    mediaType.startsWith("image/") &&
    !["image/gif", "image/svg+xml", "image/webp", "image/avif"].includes(mediaType)
  );
}

function remember(key: string, value: WireImage): WireImage {
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
  return value;
}








export async function encodeForWire(
  assetId: string,
  bytes: Uint8Array,
  mediaType: string | undefined,
): Promise<WireImage> {
  const original = { bytes, mediaType: mediaType ?? "application/octet-stream" };
  const type = mediaType ?? "";
  const cached = cache.get(assetId);
  if (cached) return cached;
  
  if (isHeicImage(type)) {
    const decoded = await decodeHeicToJpeg(bytes, assetId);
    if (!decoded.jpeg) return original;
    const shrunk =
      decoded.jpeg.byteLength <= SKIP_BELOW_BYTES
        ? undefined
        : await reencodeJpeg(decoded.jpeg, "image/jpeg");
    const wire =
      shrunk && shrunk.byteLength < decoded.jpeg.byteLength
        ? shrunk
        : decoded.jpeg;
    return remember(assetId, { bytes: wire, mediaType: "image/jpeg" });
  }
  if (!type || !encodable(type) || bytes.byteLength <= SKIP_BELOW_BYTES) return original;
  const encoded = await reencodeJpeg(bytes, type);
  if (!encoded || encoded.byteLength >= bytes.byteLength) return original;
  return remember(assetId, { bytes: encoded, mediaType: "image/jpeg" });
}


async function reencodeJpeg(
  bytes: Uint8Array,
  type: string,
): Promise<Uint8Array | undefined> {
  const canvas = await loadCanvas();
  if (!canvas) return undefined;
  try {
    const image = await canvas.loadImage(Buffer.from(bytes));
    const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height));
    
    if (scale === 1 && type === "image/jpeg") return undefined;
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const surface = canvas.createCanvas(width, height);
    const context = surface.getContext("2d");
    
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    return new Uint8Array(await surface.encode("jpeg", JPEG_QUALITY));
  } catch {
    return undefined;
  }
}


export function clearWireImageCache(): void {
  cache.clear();
}
