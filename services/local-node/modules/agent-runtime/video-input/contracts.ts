







export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 900;
export const MAX_VIDEO_FRAMES = 12;
export const FRAME_CELL_WIDTH = 320;

export const MAX_SHEET_COLUMNS = 4;
export const SHEET_JPEG_QUALITY = 82;

export interface VideoMetadata {
  durationSeconds: number;
  fps: number | null;
  width: number;
  height: number;
  hasAudio: boolean;
  frameCount: number;
  sampleStepSeconds: number;
}

export interface ExtractedFrame {
  index: number;
  timeSeconds: number;
  
  file: string;
  bytes: number;
}

export interface ExtractedVideo {
  meta: VideoMetadata;
  frames: ExtractedFrame[];
}

export class VideoDecodeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "VideoDecodeError";
  }
}

export interface VideoFrameOptions {
  maxFrames?: number;
  cellWidth?: number;
  
  timeoutMs?: number;
}
