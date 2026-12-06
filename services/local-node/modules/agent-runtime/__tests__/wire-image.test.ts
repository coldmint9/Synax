import { describe, expect, it } from "vitest";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { clearWireImageCache, encodeForWire } from "../wire-image.js";

async function screenshot(width: number, height: number): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  
  const pixels = context.createImageData(width, height);
  for (let index = 0; index < pixels.data.length; index += 4) {
    const seed = (index * 2654435761) % 4294967296;
    pixels.data[index] = seed & 0xff;
    pixels.data[index + 1] = (seed >> 8) & 0xff;
    pixels.data[index + 2] = (seed >> 16) & 0xff;
    pixels.data[index + 3] = 255;
  }
  context.putImageData(pixels, 0, 0);
  return new Uint8Array(await canvas.encode("png"));
}

describe("encodeForWire", () => {
  it("downscales a capture-sized screenshot and re-encodes it as JPEG", async () => {
    clearWireImageCache();
    const original = await screenshot(2880, 1800);
    expect(original.byteLength).toBeGreaterThan(128 * 1024);
    const wire = await encodeForWire("asset_large", original, "image/png");
    expect(wire.mediaType).toBe("image/jpeg");
    expect(wire.bytes.byteLength).toBeLessThan(original.byteLength);
    const decoded = await loadImage(Buffer.from(wire.bytes));
    expect(Math.max(decoded.width, decoded.height)).toBeLessThanOrEqual(1568);
    
    expect(decoded.width / decoded.height).toBeCloseTo(2880 / 1800, 2);
  });

  it("leaves a small image untouched", async () => {
    clearWireImageCache();
    const small = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const wire = await encodeForWire("asset_small", small, "image/png");
    expect(wire.bytes).toBe(small);
    expect(wire.mediaType).toBe("image/png");
  });

  it("never drops an attachment it cannot decode", async () => {
    clearWireImageCache();
    const corrupt = new Uint8Array(300 * 1024).fill(7);
    const wire = await encodeForWire("asset_corrupt", corrupt, "image/png");
    expect(wire.bytes).toBe(corrupt);
    expect(wire.mediaType).toBe("image/png");
  });

  it("keeps formats whose form matters", async () => {
    clearWireImageCache();
    const gif = new Uint8Array(300 * 1024).fill(9);
    const wire = await encodeForWire("asset_gif", gif, "image/gif");
    expect(wire.bytes).toBe(gif);
    expect(wire.mediaType).toBe("image/gif");
  });
});
