import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResolvedModelSelection } from "../../../infrastructure/llm-runtime/types.js";
import type { LlmGatewayMessage } from "../../../infrastructure/llm-runtime/types.js";
import type { InputCapabilities, RuntimeAsset } from "../content-parts.js";







const VIDEO_ID = `asset_${"a".repeat(32)}`;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const contactSheet = vi.fn();

const videoAsset = (overrides: Partial<RuntimeAsset> = {}): RuntimeAsset => ({
  id: VIDEO_ID,
  projectId: "project",
  filename: "录屏.mov",
  mediaType: "video/quicktime",
  size: 4 * 1024 * 1024,
  sha256: "sha-video",
  createdAt: "2026-11-11T00:00:00.000Z",
  ...overrides,
});

let asset: RuntimeAsset = videoAsset();

vi.mock("../media-assets.js", () => ({
  getAsset: (id: string) => {
    if (id !== asset.id) throw new Error(`unknown asset ${id}`);
    return asset;
  },
  readAsset: async () => Buffer.from("video-bytes"),
  modelContentParts: () => [],
  prepareAssets: async () => undefined,
  validateAssets: () => [],
}));

vi.mock("../video-input/index.js", async () => {
  const actual = await vi.importActual<typeof import("../video-input/index.js")>(
    "../video-input/index.js",
  );
  return { ...actual, videoContactSheet: contactSheet };
});

const { assertMediaCapabilities, nativeInputCapabilities, resolveMediaMessages } =
  await import("../media-capabilities.js");
const { VideoDecodeError } = await import("../video-input/contracts.js");

const selection = (input: {
  npm: string;
  modalities: Array<"text" | "image" | "video">;
}): ResolvedModelSelection =>
  ({
    providerId: "fixture",
    modelId: "fixture-model",
    apiFormat: "openai",
    provider: { npm: input.npm, api: "https://provider.test/v1" },
    config: { baseUrl: "https://provider.test/v1" },
    modelDef: { inputModalities: input.modalities },
  }) as unknown as ResolvedModelSelection;

const vision = () =>
  selection({ npm: "@ai-sdk/openai-compatible", modalities: ["text", "image"] });
const textOnly = () =>
  selection({ npm: "@ai-sdk/openai-compatible", modalities: ["text"] });
const nativeVideo = () =>
  selection({ npm: "@ai-sdk/google", modalities: ["text", "image", "video"] });

const capabilityOf = (value: ResolvedModelSelection): InputCapabilities =>
  nativeInputCapabilities(value);

const videoPart = (id = VIDEO_ID) => ({
  type: "file" as const,
  data: new URL(`synax-asset:${id}`),
  mediaType: "video/quicktime",
  filename: "录屏.mov",
});

const sheet = {
  pages: [
    {
      bytes: JPEG,
      mediaType: "image/jpeg",
      context: "视频 录屏.mov 的帧序列联系表：2x2 网格。",
    },
  ],
  text: "视频：录屏.mov（640x360，12.0 秒）\n时间轴：#1 00:00.0  ·  #2 00:06.0",
};


interface WirePart {
  type: string;
  text?: string;
  mediaType?: string;
  filename?: string;
  data?: unknown;
}

const flat = (messages: LlmGatewayMessage[]): WirePart[] =>
  messages.flatMap((message) =>
    Array.isArray(message.content) ? (message.content as unknown as WirePart[]) : [],
  );

beforeEach(() => {
  asset = videoAsset();
  contactSheet.mockReset();
  contactSheet.mockResolvedValue(sheet);
});

describe("a video input on a model without native video", () => {
  it("is accepted because the frame sheet is what travels", () => {
    const capability = capabilityOf(vision());
    expect(capability.modalities).not.toContain("video");
    expect(() => assertMediaCapabilities([asset], capability)).not.toThrow();
  });

  it("does not charge the clip against the request size budget", () => {
    const capability = {
      ...capabilityOf(vision()),
      maxFileBytes: 1024 * 1024,
      maxTotalBytes: 1024 * 1024,
    };
    
    expect(() =>
      assertMediaCapabilities([videoAsset({ size: 40 * 1024 * 1024 })], capability),
    ).not.toThrow();
  });

  it("stays refused when the model reads neither video nor images", () => {
    expect(() => assertMediaCapabilities([asset], capabilityOf(textOnly()))).toThrow(
      /accepts neither video nor images/,
    );
  });

  it("becomes timeline text plus one image part", async () => {
    const [message] = await resolveMediaMessages(
      [{ role: "user", content: [videoPart()] }],
      vision(),
      "project",
    );
    const parts = flat([message]).filter((part) => part.type !== "text");
    expect(contactSheet).toHaveBeenCalledTimes(1);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({
      type: "file",
      mediaType: "image/jpeg",
      filename: "录屏.mov.frames.jpg",
    });
    expect(Buffer.isBuffer(parts[0].data)).toBe(true);
    const text = flat([message]).filter((part) => part.type === "text");
    expect(text[0].text).toContain("#1 00:00.0");
    expect(text[1].text).toContain("帧序列联系表");
    expect(flat([message])).not.toContainEqual(videoPart());
  });

  it("decodes once for a clip referenced by several messages", async () => {
    await resolveMediaMessages(
      [
        { role: "user", content: [videoPart()] },
        { role: "user", content: [videoPart()], providerOptions: { synax: { toolCallId: "call" } } },
      ],
      vision(),
      "project",
    );
    expect(contactSheet).toHaveBeenCalledTimes(1);
  });

  it("keeps the original stream when the provider declares video", async () => {
    const capability = capabilityOf(nativeVideo());
    expect(capability.modalities).toContain("video");
    const [message] = await resolveMediaMessages(
      [{ role: "user", content: [videoPart()] }],
      nativeVideo(),
      "project",
    );
    expect(contactSheet).not.toHaveBeenCalled();
    expect(flat([message])).toContainEqual(
      expect.objectContaining({ type: "file", mediaType: "video/quicktime" }),
    );
  });

  it("degrades to an explicit note when decoding fails", async () => {
    contactSheet.mockRejectedValue(
      new VideoDecodeError("runtime-missing", "video decoding needs the bundled Python runtime"),
    );
    const [message] = await resolveMediaMessages(
      [{ role: "user", content: [videoPart()] }],
      vision(),
      "project",
    );
    const parts = flat([message]);
    expect(parts.every((part) => part.type === "text")).toBe(true);
    expect(parts[0].text).toContain("抽帧失败");
    expect(parts[0].text).toContain("不要描述或推断");
  });
});
