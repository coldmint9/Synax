import { runtimeAsset } from "../../../infrastructure/runtime/runtime-paths.js";
import { resolvePythonRuntime } from "../../../infrastructure/runtime/python-runtime.js";
import { runCommand } from "../tools/exec-async.js";
import {
  FRAME_CELL_WIDTH,
  MAX_VIDEO_FRAMES,
  MAX_VIDEO_SECONDS,
  VideoDecodeError,
  type ExtractedVideo,
} from "./contracts.js";

const DEFAULT_TIMEOUT_MS = 90_000;










export async function extractVideoFrames(input: {
  videoPath: string;
  outDir: string;
  maxFrames?: number;
  cellWidth?: number;
  timeoutMs?: number;
}): Promise<ExtractedVideo> {
  const python = resolvePythonRuntime();
  if (!python)
    throw new VideoDecodeError(
      "runtime-missing",
      "video decoding needs the bundled Python runtime; this build has none",
    );
  const script = runtimeAsset(
    import.meta.url,
    "video-frames.py",
    "video-input/video-frames.py",
  );
  const result = await runCommand(
    python,
    ["-I", "-B", "-X", "utf8", script],
    {
      env: {},
      inheritEnv: false,
      timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBufferBytes: 4 * 1024 * 1024,
      stdin: JSON.stringify({
        video: input.videoPath,
        out_dir: input.outDir,
        max_frames: input.maxFrames ?? MAX_VIDEO_FRAMES,
        cell_width: input.cellWidth ?? FRAME_CELL_WIDTH,
        max_seconds: MAX_VIDEO_SECONDS,
      }),
    },
  );
  if (result.error)
    throw new VideoDecodeError(
      "decode-failed",
      `the video decoder could not start: ${result.error.message}`,
    );
  if (result.timedOut)
    throw new VideoDecodeError(
      "timeout",
      "video decoding exceeded its time limit; trim the clip or lower the frame count",
    );
  const payload = parseReply(result.stdout ?? "");
  if (!payload) {
    const detail = (result.stderr ?? "").trim().split("\n").slice(-1)[0];
    throw new VideoDecodeError(
      "decode-failed",
      detail
        ? `video decoding failed: ${detail}`
        : "video decoding produced no result",
    );
  }
  if (payload.ok !== true)
    throw new VideoDecodeError(
      payload.error?.code ?? "decode-failed",
      payload.error?.message ?? "video decoding failed",
    );
  if (!payload.frames?.length)
    throw new VideoDecodeError("decode-failed", "no frames were extracted");
  return { meta: payload.meta, frames: payload.frames };
}

interface DecodeReply {
  ok: boolean;
  meta: ExtractedVideo["meta"];
  frames: ExtractedVideo["frames"];
  error?: { code: string; message: string };
}


function parseReply(stdout: string): DecodeReply | undefined {
  const text = stdout.trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as DecodeReply;
  } catch {
    return undefined;
  }
}
