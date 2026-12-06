import { describe, expect, it, vi } from "vitest";

vi.mock("../sidecar/runtime-repository.js", () => ({
  runtimeClient: () => ({ historyCommand: vi.fn() }),
  decode: (bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString()),
}));

import { applyMediaBudget } from "../context-media-budget.js";
import { measureWireBytes } from "../context-measure.js";

const imageResult = (index: number) => ({
  role: "user",
  content: [
    {
      type: "tool-result",
      toolCallId: `call_${index}`,
      output: {
        type: "content",
        value: [
          { type: "text", text: `screenshot ${index}` },
          { type: "image", assetId: `asset_${index}`, mediaType: "image/png", size: 600_000, filename: `${index}.png` },
        ],
      },
    },
  ],
});

const promptWith = (count: number) => Array.from({ length: count }, (_, index) => imageResult(index));

describe("applyMediaBudget", () => {
  it("leaves a prompt that already fits untouched", () => {
    const prompt = promptWith(2);
    const result = applyMediaBudget(prompt, { maxMediaBytes: 8 * 1024 * 1024 });
    expect(result.omitted).toBe(0);
    expect(result.prompt).toBe(prompt);
  });

  it("keeps the newest attachments and references the rest by id", () => {
    const prompt = promptWith(14);
    const result = applyMediaBudget(prompt, { maxMediaBytes: 2 * 1024 * 1024, keepRecent: 3 });
    expect(result.kept).toBe(2);
    expect(result.omitted).toBe(12);
    const text = JSON.stringify(result.prompt);
    expect(text).toContain("asset_13");
    expect(text).toContain("asset_12");
    expect(text).not.toContain('"assetId":"asset_0"');
    expect(text).toContain("[attachment omitted from this request: 0.png (asset_0)");
    expect(text).toContain("Read it again if its content is required.");
  });

  it("preserves every message and the tool call each result answers", () => {
    const prompt = promptWith(6);
    const result = applyMediaBudget(prompt, { maxMediaBytes: 1024 * 1024, keepRecent: 1 });
    expect(result.prompt).toHaveLength(prompt.length);
    for (const [index, message] of result.prompt.entries()) {
      const content = (message as { content: Array<Record<string, unknown>> }).content;
      expect(content[0]["type"]).toBe("tool-result");
      expect(content[0]["toolCallId"]).toBe(`call_${index}`);
      expect(content[0]["output"]).toBeTruthy();
    }
  });

  it("keeps the newest attachment even when it alone exceeds the ceiling", () => {
    const prompt = [imageResult(0), imageResult(1)];
    const result = applyMediaBudget(prompt, { maxMediaBytes: 10_000 });
    expect(result.kept).toBe(1);
    expect(JSON.stringify(result.prompt)).toContain("asset_1");
  });

  it("is deterministic for the same input", () => {
    const prompt = promptWith(9);
    const once = applyMediaBudget(prompt, { maxMediaBytes: 1_500_000 });
    const twice = applyMediaBudget(prompt, { maxMediaBytes: 1_500_000 });
    expect(JSON.stringify(once.prompt)).toBe(JSON.stringify(twice.prompt));
    expect(once.kept).toBe(twice.kept);
  });

  it("brings the failing session's payload under a gateway limit", () => {
    const limit = 8 * 1024 * 1024;
    const chunks = promptWith(14);
    const before = measureWireBytes({ prompt: chunks });
    expect(before.total).toBeGreaterThan(10 * 1024 * 1024);
    const trimmed = applyMediaBudget(chunks, { maxMediaBytes: Math.floor(limit * 0.6) });
    const after = measureWireBytes({ prompt: trimmed.prompt });
    expect(after.total).toBeLessThan(limit);
    expect(trimmed.kept).toBeGreaterThan(0);
    expect(trimmed.omitted).toBeGreaterThan(0);
  });
});
