import { describe, expect, it, vi } from "vitest";

vi.mock("../sidecar/runtime-repository.js", () => ({
  runtimeClient: () => ({ historyCommand: vi.fn() }),
  decode: (bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString()),
}));

import { measureWireBytes } from "../context-measure.js";


const encoded = (bytes: number) => Math.ceil((bytes * 4) / 3);
const OVERHEAD = 128;

describe("measureWireBytes", () => {
  it("counts text only when the prompt carries no media", () => {
    const usage = measureWireBytes({
      systemPrompt: "你是助手",
      tools: [{ name: "file.read", inputSchema: { type: "object" } }],
      prompt: [{ role: "user", content: "你好" }],
    });
    expect(usage.media).toBe(0);
    expect(usage.attachments).toBe(0);
    expect(usage.text).toBe(usage.total);
    
    expect(usage.total).toBeGreaterThanOrEqual(6);
    expect(usage.total).toBeLessThan(400);
  });

  it("charges an asset reference by its base64 expansion", () => {
    const usage = measureWireBytes({
      prompt: [
        { role: "user", content: [{ type: "image", assetId: "asset_a", mediaType: "image/png", size: 600_000 }] },
      ],
    });
    expect(usage.attachments).toBe(1);
    expect(usage.media).toBe(encoded(600_000) + OVERHEAD);
  });

  it("charges materialized bytes exactly like a reference", () => {
    const referenced = measureWireBytes({
      prompt: [{ role: "user", content: [{ type: "image", assetId: "asset_a", mediaType: "image/png", size: 600_000 }] }],
    });
    const materialized = measureWireBytes({
      prompt: [{ role: "user", content: [{ type: "image", data: new Uint8Array(600_000), mediaType: "image/png" }] }],
    });
    expect(materialized.media).toBe(referenced.media);
    expect(materialized.total).toBe(referenced.total);
  });

  it("finds media nested inside a tool result", () => {
    const usage = measureWireBytes({
      prompt: [
        {
          role: "user",
          content: [
            {
              type: "tool-result",
              toolCallId: "call_1",
              output: { type: "content", value: [{ type: "text", text: "screenshot" }, { type: "image", data: new Uint8Array(300_000) }] },
            },
          ],
        },
      ],
    });
    expect(usage.attachments).toBe(1);
    expect(usage.media).toBe(encoded(300_000) + OVERHEAD);
  });

  it("keeps text bytes independent of the media it travels with", () => {
    const text = "a".repeat(50_000);
    const without = measureWireBytes({ prompt: [{ role: "user", content: text }] });
    const withImage = measureWireBytes({
      prompt: [{ role: "user", content: [{ type: "text", text }, { type: "image", data: new Uint8Array(100_000) }] }],
    });
    expect(withImage.text - without.text).toBeLessThan(64);
    expect(withImage.media).toBe(encoded(100_000) + OVERHEAD);
  });

  it("counts a remote image URL as text, never as an expansion", () => {
    const url = "https://cdn.example.test/shot.png";
    const usage = measureWireBytes({
      prompt: [{ role: "user", content: [{ type: "image", source: { type: "url", url }, mediaType: "image/png" }] }],
    });
    expect(usage.media).toBe(Buffer.byteLength(url) + OVERHEAD);
  });

  it("reports the size that actually trips a gateway on a screenshot-heavy prompt", () => {
    const prompt = Array.from({ length: 14 }, (_, index) => ({
      role: "user" as const,
      content: [
        { type: "tool-result", toolCallId: `call_${index}`, output: { type: "content", value: [{ type: "image", assetId: `asset_${index}`, mediaType: "image/png", size: 600_000 }] } },
      ],
    }));
    const usage = measureWireBytes({ prompt });
    expect(usage.attachments).toBe(14);
    expect(usage.media).toBeGreaterThan(10 * 1024 * 1024);
  });
});
