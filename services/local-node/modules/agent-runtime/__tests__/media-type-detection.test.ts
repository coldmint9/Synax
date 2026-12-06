import { describe, expect, it } from "vitest";
import { detectMediaType } from "../media-assets.js";
import { modalityForMime } from "../content-parts.js";


function ftyp(major: string, ...compatible: string[]): Buffer {
  const box = Buffer.alloc(16 + compatible.length * 4);
  box.writeUInt32BE(box.length, 0);
  box.write("ftyp", 4, "ascii");
  box.write(major, 8, "ascii");
  compatible.forEach((brand, index) =>
    box.write(brand, 16 + index * 4, "ascii"),
  );
  return box;
}

describe("detectMediaType", () => {
  it("reads a HEIC still as an image instead of a movie", () => {
    expect(detectMediaType(ftyp("heic", "mif1", "heic"), "IMG_0001.HEIC")).toBe(
      "image/heic",
    );
    expect(detectMediaType(ftyp("mif1", "heic", "hevc"), "IMG_0002.heic")).toBe(
      "image/heic",
    );
    expect(detectMediaType(ftyp("heix"), "IMG_0003.heic")).toBe("image/heic");
  });

  it("routes a HEIC attachment to the image modality, never the video one", () => {
    const mediaType = detectMediaType(ftyp("heic", "mif1", "heic"), "IMG_0005.heic");
    expect(modalityForMime(mediaType)).toBe("image");
  });

  it("keeps the other ISO-BMFF kinds where they were", () => {
    expect(detectMediaType(ftyp("avif", "mif1", "miaf"), "shot.avif")).toBe(
      "image/avif",
    );
    expect(
      detectMediaType(ftyp("isom", "iso2", "avc1", "mp41"), "clip.mp4"),
    ).toBe("video/mp4");
    expect(detectMediaType(ftyp("qt  "), "clip.mov")).toBe("video/quicktime");
    expect(detectMediaType(ftyp("M4A ", "isom"), "voice.m4a")).toBe("audio/mp4");
  });

  it("treats a declared image/heif as the same still image", () => {
    expect(
      detectMediaType(ftyp("heic", "mif1"), "IMG_0004.heif", "image/heif"),
    ).toBe("image/heic");
  });
});
