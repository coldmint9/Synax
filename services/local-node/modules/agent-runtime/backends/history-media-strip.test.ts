import { describe, expect, it, vi } from "vitest";
import { MIN_INLINE_MEDIA_CHARS, stripInlineHistoryMedia } from "./history-media-strip.js";


function pngBase64(bytes = 6000): string {
  const header = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const body = Buffer.alloc(bytes, 7);
  return Buffer.concat([header, body]).toString("base64");
}

function store() {
  return vi.fn(async (bytes: Buffer, filename: string, mediaType: string) => ({
    id: `asset_${"a".repeat(32)}`,
    mediaType,
    size: bytes.length,
    filename,
  }));
}

describe("stripInlineHistoryMedia", () => {
  it("replaces the flattened screenshot carrier with a reference", async () => {
    const create = store();
    const payload = pngBase64();
    const value = {
      role: "tool",
      content: JSON.stringify({
        type: "content",
        value: [
          { type: "text", text: '{"asset":{"id":"asset_x"}}' },
          { type: "text", text: payload, mediaType: "image/png", filename: "home-current.png" },
        ],
      }),
    };
    const result = await stripInlineHistoryMedia(value, { store: create });
    expect(result.stripped).toBe(1);
    expect(result.bytesSaved).toBe(payload.length);
    const content = JSON.parse(String((result.value as { content: string }).content));
    expect(content.value[0].type).toBe("text");
    expect(content.value[1]).toMatchObject({
      type: "image",
      assetId: `asset_${"a".repeat(32)}`,
      mediaType: "image/png",
      inline: false,
    });
    expect(String((result.value as { content: string }).content)).not.toContain(payload.slice(0, 256));
  });

  it("replaces a provider-shaped base64 media block", async () => {
    const create = store();
    const value = {
      content: [{ type: "image", source: { type: "base64", data: pngBase64() }, mediaType: "image/png" }],
    };
    const result = await stripInlineHistoryMedia(value, { store: create });
    expect(result.stripped).toBe(1);
    expect((result.value as { content: Array<Record<string, unknown>> }).content[0]).toMatchObject({
      type: "image",
      assetId: `asset_${"a".repeat(32)}`,
    });
    expect(JSON.stringify(result.value)).not.toContain("base64");
  });

  it("replaces a data URL string with an asset id", async () => {
    const create = store();
    const value = { body: `data:image/png;base64,${pngBase64()}` };
    const result = await stripInlineHistoryMedia(value, { store: create });
    expect(result.stripped).toBe(1);
    expect((result.value as { body: string }).body).toBe(`asset_${"a".repeat(32)}`);
  });

  it("leaves short and plain text untouched", async () => {
    const create = store();
    const value = {
      content: "x".repeat(MIN_INLINE_MEDIA_CHARS + 10),
      note: { type: "text", text: "hello" },
      json: JSON.stringify({ type: "text", text: "not media" }),
    };
    const result = await stripInlineHistoryMedia(value, { store: create });
    expect(result.stripped).toBe(0);
    expect(result.value).toEqual(value);
    expect(create).not.toHaveBeenCalled();
  });

  it("stores one asset per distinct payload", async () => {
    const create = store();
    const payload = pngBase64();
    const value = {
      a: { type: "text", text: payload, mediaType: "image/png" },
      b: { type: "text", text: payload, mediaType: "image/png" },
    };
    const result = await stripInlineHistoryMedia(value, { store: create });
    expect(result.stripped).toBe(2);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("keeps the original bytes when storing fails", async () => {
    const failing = vi.fn(async () => {
      throw new Error("disk full");
    });
    const payload = pngBase64();
    const value = { part: { type: "text", text: payload, mediaType: "image/png" } };
    const result = await stripInlineHistoryMedia(value, { store: failing });
    expect(result.stripped).toBe(0);
    expect(result.failed).toBe(1);
    expect((result.value as { part: { text: string } }).part.text).toBe(payload);
  });

  it("does not touch a part that already carries an asset reference", async () => {
    const create = store();
    const value = { part: { type: "image", assetId: `asset_${"b".repeat(32)}` } };
    const result = await stripInlineHistoryMedia(value, { store: create });
    expect(result.stripped).toBe(0);
    expect(result.value).toEqual(value);
  });
});
