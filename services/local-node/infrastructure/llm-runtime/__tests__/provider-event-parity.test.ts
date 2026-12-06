import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ensureTestRuntime } from "../../../../test-fixtures/rust-runtime.js";
import { streamProvider } from "../native-client.js";







beforeAll(ensureTestRuntime);
const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections(); server.close(() => resolve());
  })));
});

type Protocol = "anthropic" | "openai-responses";
type Scenario = "omitted-thinking" | "interleaved" | "redacted-thinking" | "max-tokens";
const ARGS = '{"command":"ls"}';

function anthropicStream(scenario: Scenario, send: (type: string, value: object) => void) {
  send("message_start", { message: { id: "m", model: "f", type: "message", role: "assistant", content: [], usage: { input_tokens: 7, output_tokens: 0 } } });
  let index = 0;
  const thinking = (text: string, signature: string) => {
    send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
    if (text) send("content_block_delta", { index, delta: { type: "thinking_delta", thinking: text } });
    send("content_block_delta", { index, delta: { type: "signature_delta", signature } });
    send("content_block_stop", { index: index++ });
  };
  const redacted = () => {
    send("content_block_start", { index, content_block: { type: "redacted_thinking", data: "RED" } });
    send("content_block_stop", { index: index++ });
  };
  const text = (value: string) => {
    send("content_block_start", { index, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index, delta: { type: "text_delta", text: value } });
    send("content_block_stop", { index: index++ });
  };
  const tool = (id: string) => {
    send("content_block_start", { index, content_block: { type: "tool_use", id, name: "bash", input: {} } });
    send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: ARGS } });
    send("content_block_stop", { index: index++ });
  };
  let stop = "end_turn";
  if (scenario === "omitted-thinking") { thinking("", "SIG"); text("answer"); }
  if (scenario === "redacted-thinking") { redacted(); text("answer"); }
  if (scenario === "interleaved") { thinking("t1", "S1"); text("pre"); tool("a"); tool("b"); stop = "tool_use"; }
  if (scenario === "max-tokens") { thinking("t", "S"); text("cut"); stop = "max_tokens"; }
  send("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: 3 } });
  send("message_stop", {});
}

function responsesStream(scenario: Scenario, send: (type: string, value: object) => void) {
  const output: object[] = [];
  const add = (item: Record<string, unknown>, deltas: Array<[string, object]> = []) => {
    const outputIndex = output.length;
    const open = { ...item, ...(item.content ? { content: [] } : {}), ...(item.type === "reasoning" ? { summary: [] } : {}), ...(item.arguments !== undefined ? { arguments: "" } : {}) };
    send("response.output_item.added", { output_index: outputIndex, item: open });
    for (const [type, value] of deltas) send(type, { output_index: outputIndex, ...value });
    send("response.output_item.done", { output_index: outputIndex, item });
    output.push(item);
  };
  const reasoning = (value: string) => {
    const id = `rs${output.length}`;
    add({ type: "reasoning", id, summary: value ? [{ type: "summary_text", text: value }] : [], encrypted_content: "ENC" },
      value ? [["response.reasoning_summary_text.delta", { item_id: id, summary_index: 0, delta: value }]] : []);
  };
  const message = (value: string) => {
    const id = `m${output.length}`;
    add({ type: "message", id, role: "assistant", status: "completed", content: [{ type: "output_text", text: value, annotations: [] }] },
      [["response.output_text.delta", { content_index: 0, item_id: id, delta: value }]]);
  };
  const call = (callId: string) => {
    const id = `fc${output.length}`;
    add({ type: "function_call", id, call_id: callId, name: "bash", arguments: ARGS, status: "completed" },
      [["response.function_call_arguments.delta", { item_id: id, delta: ARGS }]]);
  };
  let status = "completed";
  let extra: object = {};
  if (scenario === "omitted-thinking" || scenario === "redacted-thinking") { reasoning(""); message("answer"); }
  if (scenario === "interleaved") { reasoning("t1"); message("pre"); call("a"); call("b"); }
  if (scenario === "max-tokens") {
    reasoning("t"); message("cut");
    status = "incomplete"; extra = { incomplete_details: { reason: "max_output_tokens" } };
  }
  send(status === "incomplete" ? "response.incomplete" : "response.completed", {
    response: { id: "resp", model: "f", status, ...extra, output, usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } },
  });
}

async function collect(protocol: Protocol, scenario: Scenario) {
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) {  }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type: string, value: object) => response.write(`data: ${JSON.stringify({ type, ...value })}\n\n`);
    (protocol === "anthropic" ? anthropicStream : responsesStream)(scenario, send);
    response.end();
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const events: Array<Record<string, any>> = [];
  for await (const event of streamProvider({
    providerId: "parity", apiFormat: protocol, baseUrl, apiKey: "k", model: "f",
    prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
    tools: [{ type: "function", name: "bash", description: "d", inputSchema: { type: "object", properties: { command: { type: "string" } } } }],
  } as never)) events.push(event as Record<string, any>);
  return events;
}


type VisibleEvent =
  | { type: "reasoning-delta" | "text-delta"; delta: unknown }
  | { type: "tool-call"; id: unknown; name: unknown; input: unknown }
  | { type: "assistant-message"; content: unknown }
  | { type: "finish"; reason: unknown; raw: unknown };


function visible(events: Array<Record<string, any>>): VisibleEvent[] {
  
  return events.flatMap<VisibleEvent>(event => {
    switch (event.type) {
      case "reasoning-delta": case "text-delta": return [{ type: event.type, delta: event.delta }];
      case "tool-call": return [{ type: event.type, id: event.toolCallId, name: event.toolName, input: event.input }];
      case "assistant-message": return [{ type: event.type, content: event.message.content }];
      case "finish": return [{ type: event.type, reason: event.finishReason, raw: event.rawFinishReason }];
      default: return [];
    }
  });
}

describe.each<Scenario>(["omitted-thinking", "interleaved", "redacted-thinking", "max-tokens"])(
  "Anthropic and Responses reach the host as the same events: %s", scenario => {
    it("matches", async () => {
      const [anthropic, responses] = [await collect("anthropic", scenario), await collect("openai-responses", scenario)];
      expect(visible(anthropic)).toEqual(visible(responses));
      const extra = anthropic.filter(event => event.type === "reasoning-signature");
      expect(extra.length > 0).toBe(scenario !== "redacted-thinking");
      expect(responses.some(event => event.type === "reasoning-signature")).toBe(false);
    }, 30_000);
  },
);

it("keeps thinking before the answer and tool calls in arrival order on both protocols", async () => {
  for (const protocol of ["anthropic", "openai-responses"] as const) {
    const types = visible(await collect(protocol, "interleaved")).map(event => event.type);
    expect(types).toEqual(["reasoning-delta", "text-delta", "assistant-message", "tool-call", "tool-call", "finish"]);
  }
}, 30_000);
