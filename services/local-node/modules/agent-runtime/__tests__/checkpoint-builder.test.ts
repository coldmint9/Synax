import { describe, expect, it, vi } from "vitest";
import { buildContextCheckpoint, type CheckpointBuilderInput, type CheckpointTextSlice } from "../checkpoint-builder.js";

const summary = { goal: ["Investigate"], constraints: ["Keep original evidence"], decisions: [], completedWork: [], evidence: [], failures: [], openQuestions: [], nextActions: ["Read the evidence"] };
const identity = { version: 1 as const, id: "cmp", sessionId: "s", compactionRunId: "run-cmp", throughRevision: 100, throughStepId: "step", sourceFingerprint: "a".repeat(64), createdAt: "2026-10-23T00:00:00Z" };
async function* pages(items: CheckpointTextSlice[]) { for (let i = 0; i < items.length; i += 8) yield items.slice(i, i + 8); }
function input(overrides: Partial<CheckpointBuilderInput> = {}): CheckpointBuilderInput {
  return {
    identity, previous: null,
    pages: pages([{ objectId: "object-1", role: "assistant", text: "Observed error", offset: 0 }]),
    budget: { contextLimit: 5000, inputLimit: 4000, outputReserve: 1000 }, summaryBudget: 500,
    countTokens: text => Math.ceil(text.length / 3), signal: new AbortController().signal,
    generate: vi.fn(async () => ({ text: JSON.stringify({ summary, sourceRefs: [] }), finishReason: "stop" })),
    ...overrides,
  };
}
const reply = (value: unknown) => vi.fn(async () => ({ text: JSON.stringify(value), finishReason: "stop" }));

describe("single-request checkpoint builder", () => {
  it("excludes a large tool transcript and summarizes all dialogue pages once", async () => {
    const args = input({
      budget: { contextLimit: 60_000, inputLimit: 50_000, outputReserve: 4_000 },
      pages: pages([
        { objectId: "tool", role: "tool", text: "TOOL_PAYLOAD".repeat(100_000), offset: 0 },
        { objectId: "system", role: "system", text: "INTERNAL_STATE", offset: 0 },
        ...Array.from({ length: 200 }, (_, i) => ({ objectId: `o-${i}`, role: i % 2 ? "assistant" : "user", text: `Reply ${i}`, offset: 0 })),
      ]),
    });
    expect(await buildContextCheckpoint(args)).toMatchObject({ summary });
    expect(args.generate).toHaveBeenCalledTimes(1);
    const request = vi.mocked(args.generate).mock.calls[0][0];
    expect(request.data).toContain("Reply 199");
    expect(request.data).not.toMatch(/TOOL_PAYLOAD|INTERNAL_STATE/);
    expect(request.instructions).toContain("The summary must fit 500 tokens.");
  });

  it("merges the previous summary once without rereading sealed history", async () => {
    const args = input({ previous: { summary, sourceRefs: ["previous-ref"] } });
    await buildContextCheckpoint(args);
    const request = vi.mocked(args.generate).mock.calls[0][0];
    expect(request.data.split("Investigate")).toHaveLength(2);
    expect(args.generate).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized dialogue before spending a model request", async () => {
    const args = input({ pages: pages([{ objectId: "o", role: "assistant", text: "检查 🦀 ".repeat(2500), offset: 0 }]) });
    await expect(buildContextCheckpoint(args)).rejects.toThrow("checkpoint_source_exceeds_budget");
    expect(args.generate).not.toHaveBeenCalled();
  });

  it("keeps UTF-8 text and fits both provider limits", async () => {
    const args = input({ pages: pages([{ objectId: "o", role: "assistant", text: "检查 🦀 ".repeat(200), offset: 0 }]) });
    await buildContextCheckpoint(args);
    const request = vi.mocked(args.generate).mock.calls[0][0];
    expect(request.data.isWellFormed()).toBe(true);
    expect(args.countTokens(request.data) + args.countTokens(request.instructions) + 128).toBeLessThanOrEqual(4000);
  });

  it("accepts complete JSON marked length-limited", async () => {
    const args = input({ generate: vi.fn(async () => ({ text: JSON.stringify({ summary, sourceRefs: [] }), finishReason: "length" })) });
    await expect(buildContextCheckpoint(args)).resolves.toMatchObject({ summary });
    expect(args.generate).toHaveBeenCalledTimes(1);
  });

  it("filters invented and tool refs while keeping supplied dialogue refs", async () => {
    const generate = vi.fn().mockResolvedValue({ text: JSON.stringify({ summary, sourceRefs: ["invented", "tool", "object-1", "object-1"] }), finishReason: "stop" });
    expect(await buildContextCheckpoint(input({ generate }))).toMatchObject({ sourceRefs: ["object-1"] });
  });

  it("reports speculative progress from reading and streamed summary tokens", async () => {
    const progress: number[] = [];
    const generate = vi.fn(async ({ onOutputTokens }: { onOutputTokens?: (tokens: number) => void }) => {
      onOutputTokens?.(250);
      onOutputTokens?.(400);
      return { text: JSON.stringify({ summary, sourceRefs: [] }), finishReason: "stop" };
    });
    await buildContextCheckpoint(input({ generate, onProgress: percent => progress.push(percent) }));
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress[0]).toBeGreaterThan(0);
    expect(progress.at(-1)).toBeGreaterThanOrEqual(60);
    expect(progress.at(-1)).toBeLessThan(100);
  });

  it("keeps a failing progress observer from breaking the compaction", async () => {
    const args = input({ onProgress: () => { throw new Error("observer down"); } });
    await expect(buildContextCheckpoint(args)).resolves.toMatchObject({ summary });
  });

  it("fails after one shorter retry also cuts off the summary", async () => {
    const generate = vi.fn(async (_request: unknown) => ({ text: '{"summary":', finishReason: "length" }));
    await expect(buildContextCheckpoint(input({ generate }))).rejects.toThrow("checkpoint_summary_truncated");
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0]).toMatchObject({ instructions: expect.stringContaining("cut off by the output limit") });
  });

  it("keeps a shorter retry after the provider cut the first JSON", async () => {
    const generate = vi.fn()
      .mockResolvedValueOnce({ text: '{"summary": {"goal": ["Inv', finishReason: "length" })
      .mockResolvedValueOnce({ text: JSON.stringify({ summary, sourceRefs: [] }), finishReason: "stop" });
    expect(await buildContextCheckpoint(input({ generate }))).toMatchObject({ summary });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("retries shorter when a gateway cut the JSON without reporting a length stop", async () => {
    const generate = vi.fn()
      .mockResolvedValueOnce({ text: '{"summary": {"goal": ["Invest', finishReason: "stop" })
      .mockResolvedValueOnce({ text: JSON.stringify({ summary, sourceRefs: [] }), finishReason: "stop" });
    expect(await buildContextCheckpoint(input({ generate }))).toMatchObject({ summary });
    expect(generate).toHaveBeenCalledTimes(2);
    const retry = generate.mock.calls[1][0] as unknown as { instructions: string };
    expect(retry.instructions).toContain("cut off by the output limit");
  });

  it("rejects empty replies after retrying once", async () => {
    const generate = vi.fn(async () => ({ text: "  ", finishReason: "stop" }));
    await expect(buildContextCheckpoint(input({ generate }))).rejects.toThrow("model returned no summary text");
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("reports the reply size when complete JSON still fails", async () => {
    const generate = vi.fn(async () => ({ text: "not json at all", finishReason: "stop" }));
    await expect(buildContextCheckpoint(input({ generate }))).rejects.toThrow("15 characters, finish=stop");
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("accepts a raw newline inside a JSON string", async () => {
    const text = '{"summary":{"goal":["first line\nsecond line"],"constraints":[],"decisions":[],"completedWork":[],"evidence":[],"failures":[],"openQuestions":[],"nextActions":[]},"sourceRefs":[]}';
    const generate = vi.fn(async () => ({ text, finishReason: "stop" }));
    expect(await buildContextCheckpoint(input({ generate }))).toMatchObject({ summary: { goal: ["first line\nsecond line"] } });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("accepts trailing commas the model wrote before a closing bracket", async () => {
    const text = '{"summary":{"goal":["Preserve literal ,} and ,]"],},"sourceRefs":[],}';
    const generate = vi.fn(async () => ({ text, finishReason: "stop" }));
    expect(await buildContextCheckpoint(input({ generate }))).toMatchObject({ summary: { goal: ["Preserve literal ,} and ,]"] } });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("accepts a single string where the contract requires an array", async () => {
    const args = input({ generate: reply({ summary: { ...summary, goal: "Continue the compaction fix" }, sourceRefs: [] }) });
    expect(await buildContextCheckpoint(args)).toMatchObject({ summary: { ...summary, goal: ["Continue the compaction fix"] } });
    expect(args.generate).toHaveBeenCalledTimes(1);
  });

  it("fills absent fields and drops unknown fields instead of failing", async () => {
    const args = input({ generate: reply({ summary: { goal: ["Investigate"], notes: ["Not part of the contract"] }, sourceRefs: [] }) });
    const checkpoint = await buildContextCheckpoint(args);
    expect(checkpoint?.summary).toEqual({ ...summary, goal: ["Investigate"], constraints: [], nextActions: [] });
    expect(checkpoint?.summary).not.toHaveProperty("notes");
  });

  it("rejects summary content it cannot represent", async () => {
    for (const value of [
      { summary: "Investigate the failure" },
      { summary: { ...summary, evidence: [1] } },
      { summary: { ...summary, decisions: { picked: "none" } } },
    ]) {
      await expect(buildContextCheckpoint(input({ generate: reply(value) }))).rejects.toThrow("unexpected summary");
    }
  });

  it("repeats the rejection reason in one correction request", async () => {
    const generate = vi.fn()
      .mockResolvedValueOnce({ text: JSON.stringify({ summary: ["Investigate", "Read the evidence"], sourceRefs: [] }), finishReason: "stop" })
      .mockResolvedValueOnce({ text: JSON.stringify({ summary, sourceRefs: [] }), finishReason: "stop" });
    expect(await buildContextCheckpoint(input({ generate }))).toMatchObject({ summary });
    expect(generate).toHaveBeenCalledTimes(2);
    const [first, correction] = generate.mock.calls;
    expect(first[0].instructions).not.toContain("was rejected");
    expect(correction[0].instructions).toContain("unexpected summary (array)");
    expect(correction[0].data).toBe(first[0].data);
  });

  it("skips the correction request when it would not fit the input budget", async () => {
    const generate = reply({ summary: ["Investigate"], sourceRefs: [] });
    const countTokens = (text: string) => Math.ceil(text.length / 3) + (text.includes("was rejected") ? 4000 : 0);
    await expect(buildContextCheckpoint(input({ generate, countTokens }))).rejects.toThrow("unexpected summary (array)");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("reports the offending field instead of the raw dump", async () => {
    const args = input({ generate: reply({ summary: { ...summary, evidence: ["x".repeat(16_385)] }, sourceRefs: [] }) });
    await expect(buildContextCheckpoint(args)).rejects.toThrow(/^checkpoint_invalid_summary: summary\.evidence(\.\d+)? \((too_big|too_small)\)$/);
  });

  it("preserves earlier facts when a summary omits the corresponding fields", async () => {
    const previous = { summary: { ...summary, evidence: ["Sealed evidence"] }, sourceRefs: ["previous-ref"] };
    const generate = reply({ summary: { goal: ["Investigate"] }, sourceRefs: [] });
    await expect(buildContextCheckpoint(input({ previous, generate }))).resolves.toMatchObject({
      summary: { evidence: ["Sealed evidence"] },
      sourceRefs: ["previous-ref"],
    });
  });

  it("keeps an attachment reference even if the model omits it", async () => {
    const args = input({
      pages: pages([{ objectId: "attached", role: "user", text: "[Attachment-only message]", hasAttachments: true, offset: 0 }]),
    });
    await expect(buildContextCheckpoint(args)).resolves.toMatchObject({ sourceRefs: ["attached"] });
  });

  it.each([false, true])("never seals incomplete history after a page fails (partial=%s)", async partial => {
    async function* failingPages() {
      if (partial) yield [{ objectId: "o", role: "user", text: "Retain this goal", offset: 0 }];
      throw new Error("history page unavailable");
    }
    const args = input({ pages: failingPages() });
    await expect(buildContextCheckpoint(args)).rejects.toThrow("history page unavailable");
    expect(args.generate).not.toHaveBeenCalled();
  });

  it("does not accept late output after cancellation", async () => {
    const controller = new AbortController();
    const args = input({ signal: controller.signal, generate: async () => {
      controller.abort(new Error("cancelled"));
      return { text: JSON.stringify({ summary, sourceRefs: [] }), finishReason: "stop" };
    } });
    await expect(buildContextCheckpoint(args)).rejects.toThrow("cancelled");
  });

  it("does not call the model without eligible dialogue", async () => {
    const args = input({ previous: { summary, sourceRefs: [] }, pages: pages([{ objectId: "tool", role: "tool", text: "output", offset: 0 }]) });
    expect(await buildContextCheckpoint(args)).toBeNull();
    expect(args.generate).not.toHaveBeenCalled();
  });
});
