import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clearHeicDecodeCache,
  decodeHeicToJpeg,
  isHeicImage,
} from "../heic-image.js";

const fixture = path.join(import.meta.dirname, "fixtures", "still.heic");

describe("HEIC stills", () => {
  it("is the still-image type the detector reports for HEIF", () => {
    expect(isHeicImage("image/heic")).toBe(true);
    expect(isHeicImage("image/jpeg")).toBe(false);
    expect(isHeicImage("video/mp4")).toBe(false);
    expect(isHeicImage(undefined)).toBe(false);
  });

  it("reports a reason instead of bytes when the file is not a HEIC", async () => {
    clearHeicDecodeCache();
    const decoded = await decodeHeicToJpeg(
      Buffer.from("this is not a picture"),
      "asset_not_a_heic",
    );
    expect(decoded.jpeg).toBeUndefined();
    expect(decoded.reason).toBeTruthy();
  });

  const staged = path.resolve(
    process.cwd(),
    "python-runtime",
    `${process.platform}-${process.arch}`,
    ...(process.platform === "win32" ? ["python.exe"] : ["bin", "python3"]),
  );
  const decoderAvailable =
    existsSync(staged) || (process.platform === "darwin" && existsSync("/usr/bin/sips"));

  describe.skipIf(!decoderAvailable)("bundled decoder", () => {
    beforeAll(() => {
      if (existsSync(staged)) process.env.SYNAX_PYTHON_RUNTIME = staged;
      clearHeicDecodeCache();
    });

    afterAll(() => {
      delete process.env.SYNAX_PYTHON_RUNTIME;
      clearHeicDecodeCache();
    });

    it("converts an iPhone-style HEIC still to JPEG", async () => {
      const decoded = await decodeHeicToJpeg(
        await fsp.readFile(fixture),
        "asset_still_fixture",
      );
      expect(decoded.reason).toBeUndefined();
      expect(decoded.jpeg?.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      expect(decoded.jpeg?.byteLength ?? 0).toBeGreaterThan(200);
    });
  });
});
