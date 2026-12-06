import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RuntimeAsset } from "../content-parts.js";
import { readAsset } from "../media-assets.js";
import { composeContactSheet, clockLabel } from "./contact-sheet.js";
import {
  FRAME_CELL_WIDTH,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_FRAMES,
  VideoDecodeError,
  type VideoFrameOptions,
} from "./contracts.js";
import { extractVideoFrames } from "./extractor.js";

export { MAX_VIDEO_BYTES, MAX_VIDEO_FRAMES, VideoDecodeError } from "./contracts.js";
export { clockLabel } from "./contact-sheet.js";


export interface VideoSheetPage {
  bytes: Buffer;
  mediaType: string;
  
  context: string;
}

export interface VideoSheetResult {
  pages: VideoSheetPage[];
  text: string;
}

const CACHE_LIMIT = 4;
const cache = new Map<string, VideoSheetResult>();

function remember(key: string, value: VideoSheetResult): VideoSheetResult {
  cache.set(key, value);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return value;
}

function extensionFor(mediaType: string): string {
  if (mediaType.includes("quicktime")) return "mov";
  if (mediaType.includes("webm")) return "webm";
  if (mediaType.includes("matroska")) return "mkv";
  return "mp4";
}








export async function videoContactSheet(
  asset: RuntimeAsset,
  options: VideoFrameOptions = {},
): Promise<VideoSheetResult> {
  if (asset.size > MAX_VIDEO_BYTES)
    throw new VideoDecodeError(
      "too-large",
      `${asset.filename} is ${(asset.size / (1024 * 1024)).toFixed(1)} MiB; video input is limited to ${MAX_VIDEO_BYTES / (1024 * 1024)} MiB`,
    );
  const maxFrames = Math.min(MAX_VIDEO_FRAMES, options.maxFrames ?? MAX_VIDEO_FRAMES);
  const cellWidth = options.cellWidth ?? FRAME_CELL_WIDTH;
  const key = `${asset.sha256}:${maxFrames}:${cellWidth}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "synax-video-"));
  try {
    const videoPath = path.join(workDir, `source.${extensionFor(asset.mediaType)}`);
    await fsp.writeFile(videoPath, await readAsset(asset.id, asset.projectId));
    const extracted = await extractVideoFrames({
      videoPath,
      outDir: path.join(workDir, "frames"),
      maxFrames,
      cellWidth,
      timeoutMs: options.timeoutMs,
    });
    const sheet = await composeContactSheet(extracted, {
      filename: asset.filename,
      cellWidth,
    });
    const timeline = extracted.frames
      .map((frame) => `#${frame.index} ${clockLabel(frame.timeSeconds)}`)
      .join("  ·  ");
    const text = [
      `视频：${asset.filename}（${extracted.meta.width}x${extracted.meta.height}，${extracted.meta.durationSeconds.toFixed(1)} 秒，${
        extracted.meta.fps ? `${extracted.meta.fps.toFixed(2)} fps，` : ""
      }${extracted.meta.hasAudio ? "有音轨（这里未转写）" : "无音轨"}）`,
      `抽帧：等间隔 ${extracted.frames.length} 帧，每 ${extracted.meta.sampleStepSeconds.toFixed(2)} 秒一帧；这是抽样，不是全部帧。`,
      `时间轴：${timeline}`,
    ].join("\n");
    return remember(key, {
      pages: [
        {
          bytes: sheet.bytes,
          mediaType: sheet.mediaType,
          context: `视频 ${asset.filename} 的帧序列联系表：${sheet.columns}x${sheet.rows} 网格，按时间顺序左到右、上到下，每格左下角是帧序号与时间戳。`,
        },
      ],
      text,
    });
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
