import { createRustMessages as createAnthropic } from "../../../../test-fixtures/rust-provider.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { ResolvedModelSelection } from "../types.js";
import { executePipeline } from "../pipeline.js";

const calls: Record<string, any>[] = [];
const selection: ResolvedModelSelection = {
  providerId: "fixture", model: "fixture/claude-sonnet-4-5", modelId: "claude-sonnet-4-5", apiFormat: "anthropic",
  provider: { id: "fixture", label: "Fixture", npm: "@ai-sdk/anthropic", env: [], supported: true, models: [] },
  modelDef: { id: "claude-sonnet-4-5", label: "Fixture", inputModalities: ["text"] },
  config: { providerId: "fixture", apiKey: "local-fixture" },
};


const messagesReply = (served: number) => served === 1
  ? { id: "msg_refused", type: "message", role: "assistant", model: "claude-sonnet-4-5", content: [],
      stop_reason: "refusal", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } }
  : { id: "msg_answered", type: "message", role: "assistant", model: "claude-sonnet-4-5",
      content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1 } };

const fixture = (served: () => number) => createAnthropic({
  apiKey: "fixture",
  fetch: async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(messagesReply(served())), { headers: { "Content-Type": "application/json" } });
  },
})("fixture");

beforeEach(() => { calls.length = 0; });

describe("a refused turn", () => {
  it("is replayed instead of failing the session", async () => {
    let served = 0;
    selection.config.baseUrl = (await fixture(() => ++served).request()).baseUrl;
    const stream = await executePipeline(
      { purpose: "validate", projectId: "project", maxTokens: 32, messages: [{ role: "user", content: "hello" }] },
      selection,
      { kind: "stream" },
    ) as { fullStream: AsyncIterable<Record<string, any>> };
    const events: Record<string, any>[] = [];
    for await (const event of stream.fullStream) events.push(event);

    expect(calls).toHaveLength(2);
    expect(events.filter(event => event.type === "retry_status").map(event => event.retry.reason))
      .toContain("refusal");
    expect(events.filter(event => event.type === "text-delta").map(event => event.text).join(""))
      .toBe("ok");
  }, 30_000);

  it("fails the turn when the replay is refused as well", async () => {
    selection.config.baseUrl = (await fixture(() => 1).request()).baseUrl;
    const stream = await executePipeline(
      { purpose: "validate", projectId: "project", maxTokens: 32, messages: [{ role: "user", content: "hello" }] },
      selection,
      { kind: "stream" },
    ) as { fullStream: AsyncIterable<Record<string, any>> };
    const events: Record<string, any>[] = [];
    let failure: unknown;
    try {
      for await (const event of stream.fullStream) events.push(event);
    } catch (error) {
      failure = error;
    }

    // Three replays over exponential backoff (2 s, 4 s, 8 s), then the verdict
    // stands: asking a fourth time would only earn the same answer.
    expect(calls).toHaveLength(4);
    expect(String(failure)).toContain("The model refused to complete the request");
    expect(String(failure)).toContain("已重试 3 次");
    expect(events.filter(event => event.type === "retry_status" && event.retry.phase === "waiting")).toHaveLength(3);
  }, 45_000);
});
