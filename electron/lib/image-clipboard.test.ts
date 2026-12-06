import { describe, expect, it } from "vitest";
import {
  clipboardImageBuffer,
  MAX_CLIPBOARD_IMAGE_BYTES,
} from "./image-clipboard.js";

describe("clipboard image bytes", () => {
  it("accepts both an ArrayBuffer and a typed-array view", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

    expect(clipboardImageBuffer(png.buffer)?.equals(Buffer.from(png))).toBe(true);
    expect(clipboardImageBuffer(png)?.equals(Buffer.from(png))).toBe(true);
  });

  it("keeps only the view's own bytes", () => {
    const backing = new Uint8Array([1, 2, 3, 4, 5]);
    const view = backing.subarray(1, 4);

    expect(clipboardImageBuffer(view)).toEqual(Buffer.from([2, 3, 4]));
  });

  it("rejects empty, oversized and non-buffer payloads", () => {
    expect(clipboardImageBuffer(new ArrayBuffer(0))).toBeNull();
    expect(
      clipboardImageBuffer(new ArrayBuffer(MAX_CLIPBOARD_IMAGE_BYTES + 1)),
    ).toBeNull();
    expect(clipboardImageBuffer("image/png")).toBeNull();
    expect(clipboardImageBuffer({ bytes: [1, 2, 3] })).toBeNull();
    expect(clipboardImageBuffer(null)).toBeNull();
  });
});
