import { beforeEach, describe, expect, it, vi } from "vitest";
import { stripInlineHistoryMedia } from "./history-media-strip.js";
import { historyMediaReplay, restoreHistoryMedia } from "./history-media-replay.js";


function png(bytes = 6000): Buffer {
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(bytes, 7)]);
}

const assetId = `asset_${"a".repeat(32)}`;

const store = vi.hoisted(() => ({ bytes: new Map<string, Buffer>(), reads: [] as string[] }));
vi.mock("../media-assets.js", () => ({
  getAsset: (id: string) => {
    if (!store.bytes.has(id)) throw new Error("Media resource no longer exists.");
    return { id, projectId: "project", mediaType: "image/png", size: store.bytes.get(id)!.length };
  },
  readAsset: async (id: string) => {
    store.reads.push(id);
    return store.bytes.get(id)!;
  },
}));

describe("restoreHistoryMedia", () => {
  it("puts back the bytes a persisted tool result kept only as a reference", async () => {
    const stored = png();
    const record = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call_1",
          output: {
            type: "content",
            value: [
              { type: "text", text: "screenshot taken" },
              { type: "image", assetId, mediaType: "image/png", bytes: stored.length, filename: "home.png", inline: false },
            ],
          },
        },
      ],
    };
    const read = vi.fn(async () => stored);
    const replayed = (await restoreHistoryMedia(record, { read })) as typeof record;
    expect(replayed.content[0].output.value[1]).toEqual({
      type: "image",
      data: stored,
      mediaType: "image/png",
      filename: "home.png",
    });
    
    expect((record.content[0].output.value[1] as { data?: unknown }).data).toBeUndefined();
  });

  it("degrades an unreachable reference to text instead of failing the request", async () => {
    const record = {
      role: "tool",
      content: [{
        type: "tool-result",
        toolCallId: "call_1",
        output: { type: "content", value: [{ type: "file", assetId, mediaType: "image/png" }] },
      }],
    };
    const replayed = (await restoreHistoryMedia(record, { read: async () => null })) as typeof record;
    const part = replayed.content[0].output.value[0] as { type: string; text?: string };
    expect(part.type).toBe("text");
    expect(part.text).toContain(assetId);
  });

  it("reads each asset once and leaves inline or text parts alone", async () => {
    const stored = png();
    const inline = { type: "image", data: stored, mediaType: "image/png" };
    const read = vi.fn(async () => stored);
    const replayed = (await restoreHistoryMedia(
      [
        { type: "text", text: "hello" },
        inline,
        { type: "file", assetId, mediaType: "image/png" },
        { type: "file", assetId, mediaType: "image/png" },
      ],
      { read },
    )) as Array<Record<string, unknown>>;
    expect(read).toHaveBeenCalledTimes(1);
    expect(replayed[0]).toEqual({ type: "text", text: "hello" });
    expect(replayed[1]).toEqual(inline);
    expect(replayed[2].data).toBe(stored);
    expect(replayed[3].data).toBe(stored);
  });

  it("reverses the strip that stored the reference", async () => {
    const stored = png();
    const original = {
      role: "tool",
      content: [{
        type: "tool-result",
        toolCallId: "call_1",
        output: {
          type: "content",
          value: [
            { type: "text", text: "screenshot taken" },
            { type: "file", data: stored, mediaType: "image/png", filename: "home.png" },
          ],
        },
      }],
    };
    const stripped = await stripInlineHistoryMedia(original, {
      store: async (bytes, filename, mediaType) => ({ id: assetId, size: bytes.length, mediaType, filename }),
    });
    expect(stripped.stripped).toBe(1);
    const replayed = (await restoreHistoryMedia(stripped.value, { read: async () => stored })) as typeof original;
    expect(replayed.content[0].output.value[1]).toEqual({
      type: "file",
      data: stored,
      mediaType: "image/png",
      filename: "home.png",
    });
  });
});

describe("historyMediaReplay", () => {
  const other = `asset_${"b".repeat(32)}`;

  beforeEach(() => {
    store.bytes.clear();
    store.reads.length = 0;
    store.bytes.set(assetId, png());
    store.bytes.set(other, png(4000));
  });

  it("reads an unchanged asset once for every later barrier of the run", async () => {
    const replay = historyMediaReplay("project");
    const first = await replay.read(assetId);
    const second = await replay.read(assetId);
    expect(first).toBe(second);
    expect(store.reads).toEqual([assetId]);
  });

  it("stays inside its byte budget instead of retaining the whole run", async () => {
    const replay = historyMediaReplay("project", png().length);
    await replay.read(assetId);
    await replay.read(other);
    store.reads.length = 0;
    
    await replay.read(assetId);
    expect(store.reads).toEqual([assetId]);
  });

  it("reports a swept asset instead of failing the replay", async () => {
    const replay = historyMediaReplay("project");
    await expect(replay.read(`asset_${"c".repeat(32)}`)).resolves.toBeNull();
  });
});
