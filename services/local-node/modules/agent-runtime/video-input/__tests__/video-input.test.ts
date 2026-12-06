import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolvePythonRuntime } from "../../../../infrastructure/runtime/python-runtime.js";
import { runCommand } from "../../tools/exec-async.js";
import { clockLabel, composeContactSheet, sheetColumns } from "../contact-sheet.js";
import { MAX_VIDEO_FRAMES, VideoDecodeError } from "../contracts.js";
import { extractVideoFrames } from "../extractor.js";
import { videoSupportsNative } from "../native-input.js";
import type { InputCapabilities } from "../../content-parts.js";

const capability = (value: Partial<InputCapabilities>): InputCapabilities =>
  ({
    verified: true,
    modalities: ["text"],
    mediaTypes: [],
    maxFiles: 10,
    maxFileBytes: 100 * 1024 * 1024,
    maxTotalBytes: 200 * 1024 * 1024,
    ...value,
  }) as InputCapabilities;

describe("video frame input", () => {
  it("formats timecodes as minutes and seconds", () => {
    expect(clockLabel(0)).toBe("00:00.0");
    expect(clockLabel(7.25)).toBe("00:07.3");
    expect(clockLabel(72.4)).toBe("01:12.4");
  });

  it("keeps the sheet grid at most four columns wide", () => {
    expect(sheetColumns(1)).toBe(1);
    expect(sheetColumns(4)).toBe(2);
    expect(sheetColumns(9)).toBe(3);
    expect(sheetColumns(MAX_VIDEO_FRAMES)).toBe(4);
  });

  it("treats video as native only when the model verifies it", () => {
    expect(videoSupportsNative(undefined, "video/mp4")).toBe(false);
    expect(
      videoSupportsNative(
        capability({ verified: false, modalities: ["video"], mediaTypes: ["video/*"] }),
        "video/mp4",
      ),
    ).toBe(false);
    expect(videoSupportsNative(capability({ modalities: ["image"] }), "video/mp4")).toBe(false);
    expect(
      videoSupportsNative(
        capability({ modalities: ["video"], mediaTypes: ["video/*"] }),
        "video/quicktime",
      ),
    ).toBe(true);
    expect(
      videoSupportsNative(
        capability({ modalities: ["video"], mediaTypes: ["video/webm"] }),
        "video/mp4",
      ),
    ).toBe(false);
  });

  it("composes a labelled single-image grid from decoded frames", async () => {
    const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "video-sheet-test-"));
    try {
      const { createCanvas } = await import("@napi-rs/canvas");
      const frames = [];
      for (let index = 1; index <= 4; index += 1) {
        const canvas = createCanvas(320, 180);
        const context = canvas.getContext("2d");
        context.fillStyle = index % 2 ? "#1f2937" : "#374151";
        context.fillRect(0, 0, 320, 180);
        const file = path.join(workDir, `frame-00${index}.jpg`);
        await fsp.writeFile(file, await canvas.encode("jpeg", 80));
        frames.push({ index, timeSeconds: index * 1.5, file, bytes: 0 });
      }
      const sheet = await composeContactSheet(
        {
          meta: {
            durationSeconds: 6,
            fps: 30,
            width: 320,
            height: 180,
            hasAudio: false,
            frameCount: 4,
            sampleStepSeconds: 1.5,
          },
          frames,
        },
        { filename: "clip.mp4", cellWidth: 320 },
      );
      expect(sheet.mediaType).toBe("image/jpeg");
      expect(sheet.columns).toBe(2);
      expect(sheet.rows).toBe(2);
      expect(sheet.width).toBeGreaterThan(600);
      
      expect(sheet.bytes.subarray(0, 2).toString("hex")).toBe("ffd8");
      expect(sheet.bytes.byteLength).toBeGreaterThan(1_000);
    } finally {
      await fsp.rm(workDir, { recursive: true, force: true });
    }
  });

  const staged = path.resolve(
    process.cwd(),
    "python-runtime",
    `${process.platform}-${process.arch}`,
    ...(process.platform === "win32" ? ["python.exe"] : ["bin", "python3"]),
  );
  const stagedAvailable = existsSync(staged);

  describe.skipIf(!stagedAvailable)("bundled decoder", () => {
    let workDir = "";
    let clip = "";
    let python = "";

    beforeAll(async () => {
      process.env.SYNAX_PYTHON_RUNTIME = staged;
      python = resolvePythonRuntime() ?? "";
      workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "video-decode-test-"));
      clip = path.join(workDir, "clip.mp4");
      const made = await runCommand(
        python,
        [
          "-I",
          "-B",
          "-c",
          [
            "import imageio_ffmpeg, subprocess, sys",
            "subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), '-y', '-f', 'lavfi',",
            "'-i', 'testsrc=size=320x180:rate=15:duration=6', '-pix_fmt', 'yuv420p', sys.argv[1]],",
            "check=True, capture_output=True)",
          ].join("\n"),
          clip,
        ],
        { env: {}, inheritEnv: false, timeoutMs: 120_000 },
      );
      
      expect(made.status, made.stderr).toBe(0);
    }, 180_000);

    afterAll(async () => {
      delete process.env.SYNAX_PYTHON_RUNTIME;
      if (workDir) await fsp.rm(workDir, { recursive: true, force: true });
    });

    it("extracts ordered stills with timestamps", async () => {
      const result = await extractVideoFrames({
        videoPath: clip,
        outDir: path.join(workDir, "frames"),
        maxFrames: 4,
        cellWidth: 320,
      });
      expect(result.meta.width).toBe(320);
      expect(result.meta.height).toBe(180);
      expect(result.meta.durationSeconds).toBeGreaterThan(5);
      expect(result.frames).toHaveLength(4);
      expect(result.frames.map((frame) => frame.timeSeconds)).toEqual(
        [...result.frames.map((frame) => frame.timeSeconds)].sort((a, b) => a - b),
      );
      for (const frame of result.frames)
        expect((await fsp.stat(frame.file)).size).toBeGreaterThan(200);
    });

    it("reports an unreadable file instead of producing an empty sheet", async () => {
      const bogus = path.join(workDir, "notes.txt");
      await fsp.writeFile(bogus, "not a video");
      await expect(
        extractVideoFrames({
          videoPath: bogus,
          outDir: path.join(workDir, "bad"),
          maxFrames: 4,
        }),
      ).rejects.toBeInstanceOf(VideoDecodeError);
    });
  });
});
