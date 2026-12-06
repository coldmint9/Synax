import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResolvedModelSelection } from "../../../infrastructure/llm-runtime/types.js";
import type { RuntimeAsset } from "../content-parts.js";
import { clearWireImageCache } from "../wire-image.js";
import {
  assertMediaCapabilities,
  nativeInputCapabilities,
  resolveMediaMessages,
} from "../media-capabilities.js";

const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

const state = vi.hoisted(() => ({
  asset: {
    id: `asset_${"h".repeat(32)}`,
    projectId: "project",
    filename: "IMG_0001.HEIC",
    mediaType: "image/heic",
    size: 2048,
    sha256: "sha-heic",
    createdAt: "2026-12-04T00:00:00.000Z",
  } as RuntimeAsset,
  decoded: {} as { jpeg?: Buffer; reason?: string },
}));

vi.mock("../media-assets.js", () => ({
  getAsset: (id: string) => {
    if (id !== state.asset.id) throw new Error(`unknown asset ${id}`);
    return state.asset;
  },
  readAsset: async () => Buffer.from("heic-bytes"),
  createAsset: async () => state.asset,
  validateAssets: () => [],
  prepareAssets: async () => undefined,
  modelContentParts: (parts: unknown[]) => parts,
}));

vi.mock("../image-input/heic-image.js", async (original) => ({
  ...(await original<typeof import("../image-input/heic-image.js")>()),
  decodeHeicToJpeg: async () => state.decoded,
}));

const selection = (
  inputModalities: Array<"text" | "image">,
): ResolvedModelSelection => ({
  model: "fixture/vision",
  modelId: "vision",
  providerId: "fixture",
  apiFormat: "openai-responses",
  provider: {
    id: "fixture",
    label: "Fixture",
    npm: "@ai-sdk/openai",
    env: [],
    models: [],
    supported: true,
  },
  config: {
    providerId: "fixture",
    apiKey: "fixture",
    baseUrl: "http://localhost:9876/v1",
  },
  modelDef: { id: "vision", label: "Vision", inputModalities },
});

const heicMessage = () => ({
  role: "user" as const,
  content: [
    {
      type: "file" as const,
      data: new URL(`synax-asset:${state.asset.id}`),
      mediaType: "image/heic",
      filename: state.asset.filename,
    },
  ],
});

const contentOf = (message: unknown) =>
  (message as { content: Array<Record<string, unknown>> }).content;

beforeEach(() => {
  clearWireImageCache();
  state.decoded = {};
});

describe("HEIC attachments on the model wire", () => {
  it("lets a vision model receive the HEIC once it becomes a JPEG", () => {
    expect(() =>
      assertMediaCapabilities(
        [state.asset],
        nativeInputCapabilities(selection(["text", "image"])),
      ),
    ).not.toThrow();
  });

  it("still refuses a HEIC for a model that takes no images at all", () => {
    expect(() =>
      assertMediaCapabilities(
        [state.asset],
        nativeInputCapabilities(selection(["text"])),
      ),
    ).toThrow(/cannot receive/);
  });

  it("sends the JPEG copy while the library keeps the HEIC original", async () => {
    state.decoded = { jpeg: JPEG };
    const [message] = await resolveMediaMessages(
      [heicMessage()],
      selection(["text", "image"]),
      "project",
    );
    const content = contentOf(message);
    expect(content).toHaveLength(1);
    expect(content[0]).toMatchObject({
      type: "file",
      mediaType: "image/jpeg",
      filename: "IMG_0001.jpg",
    });
    expect(Buffer.from(content[0].data as Uint8Array).subarray(0, 3)).toEqual(
      Buffer.from([0xff, 0xd8, 0xff]),
    );
    expect(state.asset.mediaType).toBe("image/heic");
  });

  it("states the conversion failure instead of sending an undecodable still", async () => {
    state.decoded = { reason: "the bundled Python runtime is missing" };
    const [message] = await resolveMediaMessages(
      [heicMessage()],
      selection(["text", "image"]),
      "project",
    );
    const content = contentOf(message);
    expect(content).toHaveLength(1);
    expect(content[0].type).toBe("text");
    expect(String(content[0].text)).toContain("转换成 JPEG 失败");
    expect(String(content[0].text)).toContain("bundled Python runtime");
  });
});
