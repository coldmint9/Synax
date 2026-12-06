import fsp from "node:fs/promises";
import {
  MAX_SHEET_COLUMNS,
  SHEET_JPEG_QUALITY,
  type ExtractedVideo,
} from "./contracts.js";

type CanvasApi = Pick<
  typeof import("@napi-rs/canvas"),
  "createCanvas" | "loadImage"
>;

let canvasModulePromise: Promise<CanvasApi> | undefined;
function loadCanvasModule(): Promise<CanvasApi> {
  canvasModulePromise ??= import("@napi-rs/canvas").then((module) => {
    const loaded = module as unknown as CanvasApi & { default?: CanvasApi };
    return loaded.default ?? loaded;
  });
  return canvasModulePromise;
}

export interface ContactSheet {
  bytes: Buffer;
  mediaType: "image/jpeg";
  width: number;
  height: number;
  columns: number;
  rows: number;
}

const HEADER_HEIGHT = 46;
const GAP = 8;
const LABEL_HEIGHT = 22;


export function sheetColumns(frameCount: number): number {
  if (frameCount <= 1) return 1;
  const columns = Math.ceil(Math.sqrt(frameCount));
  return Math.min(MAX_SHEET_COLUMNS, columns);
}

export function clockLabel(seconds: number): string {
  const total = Math.max(0, seconds);
  const minutes = Math.floor(total / 60);
  const rest = total - minutes * 60;
  return `${String(minutes).padStart(2, "0")}:${rest.toFixed(1).padStart(4, "0")}`;
}








export async function composeContactSheet(
  video: ExtractedVideo,
  options: { filename: string; cellWidth: number },
): Promise<ContactSheet> {
  const { createCanvas, loadImage } = await loadCanvasModule();
  const columns = sheetColumns(video.frames.length);
  const rows = Math.ceil(video.frames.length / columns);
  const cellWidth = options.cellWidth;
  const cellHeight = Math.max(
    90,
    Math.round((cellWidth * video.meta.height) / Math.max(1, video.meta.width)),
  );
  const width = columns * cellWidth + (columns + 1) * GAP;
  const rowHeight = cellHeight + LABEL_HEIGHT;
  const height = HEADER_HEIGHT + rows * rowHeight + (rows + 1) * GAP;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");

  context.fillStyle = "#101014";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#f5f5f7";
  context.font = "20px sans-serif";
  context.fillText(options.filename, GAP, 30);
  context.fillStyle = "#a1a1aa";
  context.font = "15px sans-serif";
  const summary = [
    `${video.meta.width}x${video.meta.height}`,
    `${video.meta.durationSeconds.toFixed(1)}s`,
    video.meta.fps ? `${video.meta.fps.toFixed(2)} fps` : undefined,
    `${video.frames.length} frames / ${video.meta.sampleStepSeconds.toFixed(2)}s apart`,
    video.meta.hasAudio ? "has audio" : undefined,
  ]
    .filter(Boolean)
    .join("  ·  ");
  context.fillText(summary, GAP, 30 + 18);

  for (const [position, frame] of video.frames.entries()) {
    const column = position % columns;
    const row = Math.floor(position / columns);
    const x = GAP + column * (cellWidth + GAP);
    const y = HEADER_HEIGHT + GAP + row * (rowHeight + GAP);
    const image = await loadImage(await fsp.readFile(frame.file));
    context.drawImage(image, x, y, cellWidth, cellHeight);
    context.fillStyle = "rgba(0,0,0,0.62)";
    context.fillRect(x, y + cellHeight - LABEL_HEIGHT, cellWidth, LABEL_HEIGHT);
    context.fillStyle = "#ffffff";
    context.font = "13px sans-serif";
    context.fillText(
      `#${frame.index}  ${clockLabel(frame.timeSeconds)}`,
      x + 6,
      y + cellHeight - 6,
    );
  }

  const bytes = await canvas.encode("jpeg", SHEET_JPEG_QUALITY);
  context.clearRect?.(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 1;
  return { bytes: Buffer.from(bytes), mediaType: "image/jpeg", width, height, columns, rows };
}
