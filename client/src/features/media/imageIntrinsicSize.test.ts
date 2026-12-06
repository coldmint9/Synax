import { describe, expect, it } from "vitest";
import { getMediaAttachmentKind } from "./mediaAttachmentKind";
import { fitImagePlaceholder } from "./imageIntrinsicSize";

const BOX = { maxWidth: 224, maxHeight: 128 };

describe("getMediaAttachmentKind", () => {
  it("prefers the media type and falls back to the extension", () => {
    expect(getMediaAttachmentKind("image/png", "a.png")).toBe("image");
    expect(getMediaAttachmentKind("", "shot.JPG")).toBe("image");
    expect(getMediaAttachmentKind("image/heic", "IMG_0001.HEIC")).toBe("image");
    expect(getMediaAttachmentKind("", "IMG_0002.heic")).toBe("image");
    expect(getMediaAttachmentKind("", "IMG_0003.heif")).toBe("image");
    expect(getMediaAttachmentKind("image/svg+xml", "icon.svg")).toBe("file");
    expect(getMediaAttachmentKind("video/mp4", "clip.mp4")).toBe("video");
    expect(getMediaAttachmentKind("", "voice.wav")).toBe("audio");
    expect(getMediaAttachmentKind("application/pdf", "doc.pdf")).toBe("file");
  });
});

describe("fitImagePlaceholder", () => {
  it("keeps the intrinsic aspect ratio inside the card", () => {
    expect(fitImagePlaceholder({ width: 1600, height: 900 }, BOX)).toEqual({
      width: 224,
      height: 126,
    });
    expect(fitImagePlaceholder({ width: 900, height: 1600 }, BOX)).toEqual({
      width: 72,
      height: 128,
    });
  });

  it("never enlarges an image past its own pixels", () => {
    expect(fitImagePlaceholder({ width: 32, height: 32 }, BOX)).toEqual({
      width: 32,
      height: 32,
    });
  });

  it("clamps extreme panoramas to the card without overflowing", () => {
    expect(fitImagePlaceholder({ width: 4000, height: 40 }, BOX)).toEqual({
      width: 224,
      height: 2,
    });
  });

  it("falls back to the card size for an unusable measurement", () => {
    expect(fitImagePlaceholder({ width: 0, height: 0 }, BOX)).toEqual({
      width: 224,
      height: 128,
    });
  });
});
