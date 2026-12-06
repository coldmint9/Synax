import { describe, expect, it, vi } from "vitest";
import {
  HISTORY_ENTITY_BUDGET,
  HISTORY_ENTITY_HARD_BUDGET,
  HISTORY_FIELD_BUDGET,
  boundField,
  boundHistoryEntity,
  isExternalizedRef,
  measureEntity,
} from "./history-entity-budget.js";

const big = (chars: number) => "x".repeat(chars);

function context(fail = false) {
  let index = 0;
  return {
    sessionId: "s1",
    externalize: vi.fn(async (_hint: string, bytes: Buffer) => {
      if (fail) throw new Error("asset store unavailable");
      index += 1;
      return { assetId: `asset_${String(index).padStart(32, "0").replace(/[^a-f0-9]/g, "0")}`, size: bytes.length };
    }),
  };
}

describe("boundHistoryEntity", () => {
  it("publishes a small value untouched", async () => {
    const value = { id: "m1", sessionId: "s1", role: "assistant", content: "hello" };
    const result = await boundHistoryEntity(context(), "runtime.message", value);
    expect(result).toBe(value);
  });

  it("externalizes an oversized message body and its replay copy", async () => {
    const value = {
      id: "m2",
      sessionId: "s1",
      role: "tool",
      content: big(2 * 1024 * 1024),
      metadata: { engine: "rust", rustMessage: { content: [{ type: "text", text: big(2 * 1024 * 1024) }] } },
    };
    const result = (await boundHistoryEntity(context(), "runtime.message", value)) as Record<string, unknown>;
    expect(measureEntity("runtime.message", result)).toBeLessThanOrEqual(HISTORY_ENTITY_BUDGET);
    expect(String(result.content).length).toBeLessThan(HISTORY_FIELD_BUDGET);
    const metadata = result.metadata as Record<string, unknown>;
    expect(isExternalizedRef(metadata.contentRef)).toBe(true);
    expect(isExternalizedRef(metadata.rustMessageRef)).toBe(true);
    expect(metadata.rustMessage).toBeUndefined();
  });

  it("externalizes oversized tool arguments and results", async () => {
    const value = { id: "tc1", sessionId: "s1", inputRef: { content: big(600 * 1024) }, outputRef: { result: big(600 * 1024) } };
    const result = (await boundHistoryEntity(context(), "runtime.tool_call", value)) as Record<string, unknown>;
    expect(measureEntity("runtime.tool_call", result)).toBeLessThanOrEqual(HISTORY_ENTITY_BUDGET);
    expect(isExternalizedRef(result.inputRef)).toBe(true);
    expect(isExternalizedRef(result.outputRef)).toBe(true);
    expect(result.id).toBe("tc1");
  });

  it("folds oversized work arrays and keeps the newest entries", async () => {
    const value = {
      id: "w1",
      sessionId: "s1",
      
      requirements: Array.from({ length: 300 }, (_, index) => ({ messageId: `m${index}`, text: big(10 * 1024) })),
    };
    const result = (await boundHistoryEntity(context(), "runtime.work", value)) as Record<string, unknown>;
    expect((result.requirements as unknown[]).length).toBe(50);
    expect(result.requirementsOmitted).toBe(250);
    expect((result.requirements as Array<{ messageId: string }>).at(-1)?.messageId).toBe("m299");
  });

  it("degrades to a traceable stub when the value cannot be shrunk enough", async () => {
    const value = { id: "huge", sessionId: "s1", blob: big(HISTORY_ENTITY_HARD_BUDGET + 256 * 1024) };
    const result = (await boundHistoryEntity(context(), "runtime.artifact", value)) as Record<string, unknown>;
    expect(result.historyStub).toBe(true);
    expect(result.id).toBe("huge");
    expect(result.originalBytes).toBeGreaterThan(HISTORY_ENTITY_HARD_BUDGET);
    expect(measureEntity("runtime.artifact", result)).toBeLessThan(HISTORY_ENTITY_BUDGET);
  });

  it("still publishes when the asset store is unavailable", async () => {
    const value = { id: "m3", sessionId: "s1", role: "tool", content: big(2 * 1024 * 1024) };
    const result = (await boundHistoryEntity(context(true), "runtime.message", value)) as Record<string, unknown>;
    expect(measureEntity("runtime.message", result)).toBeLessThanOrEqual(HISTORY_ENTITY_BUDGET);
    expect(String(result.content).length).toBeLessThan(HISTORY_FIELD_BUDGET);
  });
});

describe("boundField", () => {
  it("keeps a small field inline", async () => {
    const value = await boundField(context(), "runtime.tool_call", "tc", { ok: true });
    expect(value).toEqual({ ok: true });
  });

  it("externalizes a large field and keeps a preview", async () => {
    const value = (await boundField(context(), "runtime.tool_call", "tc", { blob: big(400 * 1024) })) as Record<string, unknown>;
    expect(isExternalizedRef(value)).toBe(true);
    expect(typeof value.preview).toBe("string");
  });
});

describe("isExternalizedRef", () => {
  it("recognises only asset references this module wrote", () => {
    expect(isExternalizedRef({ externalized: true, assetId: `asset_${"a".repeat(32)}` })).toBe(true);
    expect(isExternalizedRef({ assetId: `asset_${"a".repeat(32)}` })).toBe(false);
    expect(isExternalizedRef({ externalized: true, assetId: "nope" })).toBe(false);
    expect(isExternalizedRef(null)).toBe(false);
  });
});
