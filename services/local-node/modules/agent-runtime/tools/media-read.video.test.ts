import { beforeEach, describe, expect, it, vi } from "vitest";


const created: Array<{ filename: string; mediaType: string; bytes: number }> = [];
const bound: string[] = [];
let capability: Record<string, unknown> = {};
const contactSheet = vi.fn();

vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    getSession: () => ({ projectId: "proj-1" }),
    getRun: () => ({ model: "test-model" }),
  },
}));
vi.mock("../media-capabilities.js", async () => {
  
  const actual = await vi.importActual<typeof import("../media-capabilities.js")>(
    "../media-capabilities.js",
  );
  return { ...actual, sessionInputCapabilities: async () => capability };
});
vi.mock("../media-assets.js", () => ({
  createAsset: async (_projectId: string, filename: string, bytes: Buffer, mediaType?: string) => {
    created.push({ filename, mediaType: mediaType ?? "image/jpeg", bytes: bytes.byteLength });
    return {
      id: `asset_sheet${created.length}`,
      filename,
      mediaType: mediaType ?? "image/jpeg",
      size: bytes.byteLength,
      projectId: "proj-1",
    };
  },
  bindAssets: async (_sessionId: string, parts: Array<{ assetId?: string }>) => {
    for (const part of parts) if (part.assetId) bound.push(part.assetId);
  },
  getAsset: () => ({
    id: "asset_video",
    filename: "recording.mp4",
    mediaType: "video/mp4",
    size: 2 * 1024 * 1024,
    sha256: "sha-video",
    projectId: "proj-1",
  }),
  readAsset: async () => Buffer.from("fake-video-bytes"),
  sessionHasAsset: () => true,
}));
vi.mock("../video-input/index.js", async () => {
  const actual = await vi.importActual<typeof import("../video-input/index.js")>(
    "../video-input/index.js",
  );
  return { ...actual, videoContactSheet: contactSheet };
});

const { mediaReadTool } = await import("./media-read.js");

const imageOnly = {
  verified: true,
  modalities: ["text", "image"],
  mediaTypes: ["image/png", "image/jpeg"],
  maxFiles: 10,
  maxFileBytes: 100 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
};
const videoCapable = {
  ...imageOnly,
  modalities: ["text", "image", "video"],
  mediaTypes: ["image/png", "image/jpeg", "video/mp4"],
};

const sheet = {
  pages: [
    {
      bytes: Buffer.from("jpeg-bytes-not-base64-in-context"),
      mediaType: "image/jpeg",
      context: "视频 recording.mp4 的帧序列联系表：3x3 网格。",
    },
  ],
  text: "视频：recording.mp4（640x360，12.0 秒）\n时间轴：#1 00:00.7  ·  #2 00:02.0",
};

function run(args: Record<string, unknown>) {
  return mediaReadTool.execute!({
    sessionId: "session-1",
    projectId: "proj-1",
    args,
  } as never) as Promise<{
    contentParts: Array<{ type: string; text?: string; assetId?: string }>;
    displaySummary: string;
  }>;
}

beforeEach(() => {
  created.length = 0;
  bound.length = 0;
  contactSheet.mockReset();
  contactSheet.mockResolvedValue(sheet);
  capability = imageOnly;
});

describe("media.read on a video", () => {
  it("decodes frames when the model cannot read video", async () => {
    const result = await run({ assetId: "asset_video" });
    expect(contactSheet).toHaveBeenCalledTimes(1);
    expect(result.contentParts.map((part) => part.type)).toEqual(["text", "text", "image"]);
    expect(created).toEqual([
      { filename: "recording.mp4.frames.jpg", mediaType: "image/jpeg", bytes: sheet.pages[0].bytes.byteLength },
    ]);
    expect(result.contentParts[2].assetId).toBe("asset_sheet1");
    expect(result.displaySummary).toContain("帧序列联系表");
  });

  it("keeps image data out of the model context", async () => {
    const result = await run({ assetId: "asset_video" });
    const serialized = JSON.stringify(result.contentParts);
    expect(serialized).not.toMatch(/data:[^;]+;base64/);
    for (const part of result.contentParts)
      expect(part).not.toHaveProperty("bytes");
    
    expect(result.contentParts[0].text).toContain("#1 00:00.7");
    expect(bound).toContain("asset_video");
    expect(bound).toContain("asset_sheet1");
  });

  it("passes the video through when the model verifies video input", async () => {
    capability = videoCapable;
    const result = await run({ assetId: "asset_video" });
    expect(contactSheet).not.toHaveBeenCalled();
    expect(result.contentParts).toEqual([{ type: "video", assetId: "asset_video" }]);
  });

  it("forces the frame sheet with frames=true", async () => {
    capability = videoCapable;
    const result = await run({ assetId: "asset_video", frames: true });
    expect(contactSheet).toHaveBeenCalledTimes(1);
    expect(result.contentParts.some((part) => part.type === "image")).toBe(true);
  });

  it("falls back to the video when decoding fails but the model reads video", async () => {
    capability = videoCapable;
    const { VideoDecodeError } = await import("../video-input/contracts.js");
    contactSheet.mockRejectedValue(new VideoDecodeError("decode-failed", "ffmpeg failed"));
    const result = await run({ assetId: "asset_video", frames: true });
    expect(result.contentParts).toEqual([{ type: "video", assetId: "asset_video" }]);
    expect(result.displaySummary).toContain("回退");
  });

  it("reports a decode failure instead of sending nothing", async () => {
    const { VideoDecodeError } = await import("../video-input/contracts.js");
    contactSheet.mockRejectedValue(new VideoDecodeError("decode-failed", "ffmpeg failed"));
    await expect(run({ assetId: "asset_video" })).rejects.toThrow(/无法读取视频 recording\.mp4/);
  });
});
