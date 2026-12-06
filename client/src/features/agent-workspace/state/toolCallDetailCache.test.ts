import { beforeEach, describe, expect, it } from "vitest";
import type { ToolCallRecord } from "../../../adapters/transport/agentRuntime";
import {
  clearToolCallDetailCache,
  hasToolCallDetails,
  peekToolCallDetails,
  rememberToolCallDetails,
  resolveToolCallRecord,
} from "./toolCallDetailCache";

const record = (id: string, overrides: Partial<ToolCallRecord> = {}): ToolCallRecord => ({
  id,
  sessionId: "sess-1",
  runId: "run-1",
  stepId: "step-1",
  toolId: "bash",
  category: "read",
  mutability: "read",
  inputSummary: "ls",
  outputSummary: "ok",
  status: "completed",
  startedAt: "2026-01-01T00:00:00.000Z",
  endedAt: "2026-01-01T00:00:01.000Z",
  error: null,
  ...overrides,
});

describe("toolCallDetailCache", () => {
  beforeEach(() => clearToolCallDetailCache());

  it("evicts the coldest record once the byte budget is spent", () => {
    
    const big = "x".repeat(3_000_000);
    rememberToolCallDetails("first", record("first", { outputSummary: big }));
    rememberToolCallDetails("second", record("second", { outputSummary: big }));

    expect(hasToolCallDetails("first")).toBe(false);
    expect(hasToolCallDetails("second")).toBe(true);
  });

  it("keeps the entry count bounded", () => {
    for (let index = 0; index < 70; index += 1)
      rememberToolCallDetails(`call-${index}`, record(`call-${index}`));

    expect(hasToolCallDetails("call-0")).toBe(false);
    expect(hasToolCallDetails("call-69")).toBe(true);
  });

  it("never keeps media parts in the cached copy", () => {
    rememberToolCallDetails(
      "media",
      record("media", {
        contentParts: [{ type: "image", mediaId: "asset-1" } as never],
      }),
    );

    expect(peekToolCallDetails("media")?.contentParts).toBeUndefined();
  });

  it("hands media parts back from the transcript row that replaced the record", () => {
    const contentParts = [{ type: "image", mediaId: "asset-1" } as never];
    rememberToolCallDetails("media", record("media", { outputSummary: "drawn", contentParts }));

    const resolved = resolveToolCallRecord(
      record("media", { outputSummary: "draw…", contentParts }),
    ) as ToolCallRecord;

    expect(resolved.outputSummary).toBe("drawn");
    expect(resolved.contentParts).toEqual(contentParts);
  });
});
