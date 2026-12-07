import http, { type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { RustRuntimeSupervisor } from "../../../infrastructure/runtime/rust-sidecar.js";
import { streamRustAgentLoop, type RustAgentLoopEvent } from "../rust-agent-loop-client.js";

type Protocol = "openai" | "openai-responses" | "anthropic";
type WireRequest = { url: string; body: Record<string, unknown> };
let supervisor: RustRuntimeSupervisor;
let root: string;
let baseUrl: string;
let respond: (request: WireRequest, response: ServerResponse) => void;
const requests: WireRequest[] = [];
const loops: string[] = [];
const upstream = http.createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const wire = { url: request.url!, body: JSON.parse(body) as Record<string, unknown> };
  requests.push(wire);
  respond(wire, response);
});
const protocols: Protocol[] = ["openai", "openai-responses", "anthropic"];

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "synax-rust-loop-test-"));
  supervisor = new RustRuntimeSupervisor({ dataRoot: root, restartDelaysMs: Array(10).fill(10) });
  await supervisor.start();
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;
});
afterEach(async () => {
  for (const loopId of loops.splice(0)) await post("/agent-loop/cancel", { loopId });
  upstream.closeAllConnections();
  requests.length = 0;
});
afterAll(async () => {
  await supervisor?.stop();
  await new Promise<void>(resolve => upstream.close(() => resolve()));
  if (root) await rm(root, { recursive: true, force: true });
});
function post(route: string, body: unknown) {
  return fetch(`http://127.0.0.1:${process.env.SYNAX_RUNTIME_PROVIDER_PORT}${route}`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.SYNAX_RUNTIME_SIDECAR_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
}
function input(apiFormat: Protocol, maxSteps = 3) {
  return { apiFormat, baseUrl, apiKey: "fixture-key", model: "fixture", maxSteps,
    prompt: [{ role: "user", content: [{ type: "text", text: "Run both tools, then answer." }] }],
    tools: [{ name: "echo", description: "echo", inputSchema: { type: "object", properties: { value: { type: "string" } } } }],
  };
}
async function start(protocol: Protocol, maxSteps = 3) {
  const response = await post("/agent-loop/start", input(protocol, maxSteps));
  expect(response.status).toBe(200);
  const { loopId } = await response.json() as { loopId: string };
  loops.push(loopId);
  return loopId;
}
function observe(loopId: string, after = 0, timeout = 5000) {
  return streamRustAgentLoop({ ...input("openai"), loopId, after }, AbortSignal.timeout(timeout));
}
async function collect(stream: AsyncGenerator<RustAgentLoopEvent>) {
  const events: RustAgentLoopEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}
function event(response: ServerResponse, type: string, payload: object) {
  response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`);
}
function chat(response: ServerResponse, delta: object, finish: string | null = null) {
  response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: "fixture", created: 0,
    choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
}
function begin(protocol: Protocol, response: ServerResponse) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  if (protocol === "anthropic") event(response, "message_start", { message: { id: "fixture", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 2, output_tokens: 0 } } });
}
function text(protocol: Protocol, response: ServerResponse, value: string) {
  if (protocol === "openai") chat(response, { content: value });
  else if (protocol === "openai-responses") {
    event(response, "response.output_item.added", { output_index: 1, item: { id: "msg_fixture", type: "message", role: "assistant", content: [] } });
    event(response, "response.output_text.delta", { output_index: 1, item_id: "msg_fixture", content_index: 0, delta: value });
    event(response, "response.output_item.done", { output_index: 1, item: { id: "msg_fixture", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: value, annotations: [] }] } });
  }
  else {
    event(response, "content_block_start", { index: 1, content_block: { type: "text", text: "" } });
    event(response, "content_block_delta", { index: 1, delta: { type: "text_delta", text: value } });
    event(response, "content_block_stop", { index: 1 });
  }
}
function reasoning(protocol: Protocol, response: ServerResponse) {
  if (protocol === "openai") chat(response, { reasoning_content: "Consider both tools." });
  else if (protocol === "openai-responses") {
    event(response, "response.output_item.added", { output_index: 0, item: { id: "rs_fixture", type: "reasoning", summary: [] } });
    event(response, "response.reasoning_summary_text.delta", { output_index: 0, delta: "Consider both tools." });
    event(response, "response.output_item.done", { output_index: 0, item: { id: "rs_fixture", type: "reasoning", encrypted_content: "opaque-fixture", summary: [{ type: "summary_text", text: "Consider both tools." }] } });
  } else {
    event(response, "content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
    event(response, "content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "Consider both tools." } });
    event(response, "content_block_delta", { index: 0, delta: { type: "signature_delta", signature: "signed-fixture" } });
    event(response, "content_block_stop", { index: 0 });
  }
}
function tool(protocol: Protocol, response: ServerResponse, index: number, args = '{"value":"ok"}', name = "echo") {
  const id = `call_${index}`;
  if (protocol === "openai") chat(response, { tool_calls: [{ index, id, type: "function", function: { name, arguments: args } }] });
  else if (protocol === "openai-responses") {
    event(response, "response.output_item.added", { output_index: index + 2, item: { type: "function_call", id: `fc_${index}`, call_id: id, name } });
    event(response, "response.function_call_arguments.delta", { output_index: index + 2, item_id: `fc_${index}`, delta: args });
    event(response, "response.output_item.done", { output_index: index + 2, item: { type: "function_call", id: `fc_${index}`, call_id: id, name, arguments: args, status: "completed" } });
  } else {
    event(response, "content_block_start", { index: index + 2, content_block: { type: "tool_use", id, name, input: {} } });
    event(response, "content_block_delta", { index: index + 2, delta: { type: "input_json_delta", partial_json: args } });
    event(response, "content_block_stop", { index: index + 2 });
  }
}
function end(protocol: Protocol, response: ServerResponse, tools = false) {
  if (protocol === "openai") {
    chat(response, {}, tools ? "tool_calls" : "stop");
    response.end("data: [DONE]\n\n");
  } else if (protocol === "openai-responses") {
    event(response, "response.completed", { response: { usage: { input_tokens: 2, output_tokens: 3 } } });
    response.end();
  } else {
    event(response, "message_delta", { delta: { stop_reason: tools ? "tool_use" : "end_turn" }, usage: { output_tokens: 3 } });
    event(response, "message_stop", {});
    response.end();
  }
}

function boundedEnd(protocol: Protocol, response: ServerResponse, limited: boolean, tools = false) {
  if (protocol === "openai") {
    chat(response, {}, limited ? "length" : tools ? "tool_calls" : "stop");
    response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: "fixture", created: 0, choices: [],
      usage: { prompt_tokens: 2, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 3 } } })}\n\n`);
    response.end("data: [DONE]\n\n");
  } else if (protocol === "openai-responses") {
    event(response, limited ? "response.incomplete" : "response.completed", { response: {
      status: limited ? "incomplete" : "completed", ...(limited ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
      usage: { input_tokens: 2, output_tokens: 5, output_tokens_details: { reasoning_tokens: 3 } },
    } });
    response.end();
  } else {
    event(response, "message_delta", { delta: { stop_reason: limited ? "max_tokens" : tools ? "tool_use" : "end_turn" }, usage: { output_tokens: 5 } });
    event(response, "message_stop", {});
    response.end();
  }
}

it.each(protocols)("%s silently continues a length-limited answer inside one step", async protocol => {
  const prefix = "The first portion of this answer has already been delivered. ";
  respond = (_request, response) => {
    begin(protocol, response);
    reasoning(protocol, response);
    text(protocol, response, requests.length === 1 ? prefix : `${prefix}The answer is now complete.`);
    boundedEnd(protocol, response, requests.length === 1);
  };
  const events = await collect(observe(await start(protocol)));
  expect(events.at(-1)?.type).toBe("done");
  expect(requests).toHaveLength(2);
  expect(events.filter(event => event.type === "step-started")).toHaveLength(1);
  expect(events.filter(event => event.type === "assistant-message")).toHaveLength(1);
  expect(events.filter(event => event.type === "finish")).toMatchObject([{ finishReason: "stop" }]);
  expect(events.some(event => ["step-restarted", "retry_status", "error"].includes(event.type))).toBe(false);
  expect(events.filter(event => event.type === "text-delta").map(event => event.delta).join("")).toBe(`${prefix}The answer is now complete.`);
  const message = events.find(event => event.type === "assistant-message")!.message as Record<string, unknown>;
  expect(message.continuationMessages).toHaveLength(3);
  expect(JSON.stringify(requests[1].body)).toContain("Continue exactly where it stopped");
  expect(JSON.stringify(requests[1].body)).toContain(prefix);
  if (protocol === "anthropic") expect(JSON.stringify(requests[1].body)).toContain("signed-fixture");
  if (protocol === "openai-responses") expect(JSON.stringify(requests[1].body)).toContain("opaque-fixture");
  const usage = events.filter(event => event.type === "usage").at(-1)!.usage!;
  expect(usage).toMatchObject({ inputTokens: 4, outputTokens: 10, providerRequestCount: 2 });
  const tokens = events.filter(event => event.type === "text-delta").map(event => event.outputTokens!);
  expect(tokens).toEqual([...tokens].sort((a, b) => a - b));
});

it("stops length renewal when repeated requests make no visible progress", async () => {
  respond = (_request, response) => {
    begin("openai", response); reasoning("openai", response); boundedEnd("openai", response, true);
  };
  const events = await collect(observe(await start("openai")));
  expect(events.at(-1)).toMatchObject({ type: "error", error: expect.stringContaining("OUTPUT_CONTINUATION_LIMIT") });
  expect(requests).toHaveLength(2);
  expect(events.some(event => event.type === "done")).toBe(false);
});

it("continues Messages after an unsigned thinking block is cut short", async () => {
  respond = (_request, response) => {
    begin("anthropic", response);
    if (requests.length === 1) {
      event(response, "content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
      event(response, "content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "An unfinished thought" } });
      event(response, "content_block_stop", { index: 0 });
      boundedEnd("anthropic", response, true);
    } else { text("anthropic", response, "Finished."); boundedEnd("anthropic", response, false); }
  };
  const events = await collect(observe(await start("anthropic")));
  expect(events.at(-1)?.type).toBe("done");
  const messages = requests[1].body.messages as Array<{ content: Array<{ type: string; signature?: string }> }>;
  for (const part of messages.flatMap(message => Array.isArray(message.content) ? message.content : []))
    if (part.type === "thinking") expect(part.signature).toBeTruthy();
});

it("never dispatches a truncated tool batch and executes the renewed call once", async () => {
  respond = (_request, response) => {
    begin("openai", response);
    if (requests.length <= 2) {
      tool("openai", response, 0, requests.length === 1 ? '{"value":"partial' : '{"value":"complete"}');
      boundedEnd("openai", response, requests.length === 1, true);
    } else { text("openai", response, "Done."); boundedEnd("openai", response, false); }
  };
  const id = await start("openai");
  const events: RustAgentLoopEvent[] = [];
  for await (const current of observe(id)) {
    events.push(current);
    if (current.type === "tool-call") {
      expect(current.input).toEqual({ value: "complete" });
      expect((await post("/agent-loop/tool-result", { loopId: id, toolCallId: current.toolCallId, result: "ok" })).status).toBe(200);
    }
  }
  expect(events.filter(event => event.type === "tool-call")).toHaveLength(1);
  expect(events.at(-1)?.type).toBe("done");
  expect(requests).toHaveLength(3);
  expect(JSON.stringify(requests[1].body)).not.toContain('"partial');
});

it("cancels an in-flight renewal without opening another provider request", async () => {
  respond = (_request, response) => {
    begin("openai", response);
    if (requests.length === 1) { text("openai", response, "Partial answer."); boundedEnd("openai", response, true); }
    else text("openai", response, "Continuation started.");
  };
  const id = await start("openai");
  const events: RustAgentLoopEvent[] = [];
  for await (const current of observe(id)) {
    events.push(current);
    if (current.type === "text-delta" && current.delta?.includes("Continuation started"))
      expect((await post("/agent-loop/cancel", { loopId: id })).status).toBe(200);
  }
  expect(events.at(-1)?.type).toBe("cancelled");
  expect(requests).toHaveLength(2);
});

it("does not renew an incomplete response stopped by content filtering", async () => {
  respond = (_request, response) => {
    begin("openai-responses", response); text("openai-responses", response, "Partial");
    event(response, "response.incomplete", { response: { status: "incomplete", incomplete_details: { reason: "content_filter" } } });
    response.end();
  };
  const events = await collect(observe(await start("openai-responses"), 0, 25_000));
  expect(events.at(-1)?.type).toBe("error");
  // The verdict is a refusal: one attempt and three replays, none of them a
  // continuation instruction.
  expect(requests).toHaveLength(4);
}, 30_000);

it("replays a reply the classifier ended instead of failing the step", async () => {
  respond = (_request, response) => {
    begin("openai", response);
    if (requests.length === 1) {
      text("openai", response, "Half an answer");
      chat(response, {}, "content_filter");
      response.end("data: [DONE]\n\n");
      return;
    }
    text("openai", response, "The whole answer");
    end("openai", response);
  };
  const events = await collect(observe(await start("openai"), 0, 15_000));
  expect(events.at(-1)?.type).toBe("done");
  const retries = events.filter(event => event.type === "retry_status").map(event => event.retry);
  expect(retries.map(retry => retry?.reason)).toContain("refusal");
  expect(retries.map(retry => retry?.maxRetries)).toContain(3);
  // The same request is asked again: a verdict is replayed, never continued.
  expect(requests).toHaveLength(2);
  expect(requests[1].body).toEqual(requests[0].body);
  expect(events.filter(event => event.type === "text-delta").map(event => event.delta)).toContain(
    "The whole answer",
  );
}, 30_000);

it.each(protocols)("%s streams before upstream completion and replays only unacknowledged output", async protocol => {
  let finish!: () => void;
  respond = (_request, response) => {
    begin(protocol, response);
    text(protocol, response, "First token");
    finish = () => end(protocol, response);
  };
  const id = await start(protocol);
  const stream = observe(id);
  const seen: RustAgentLoopEvent[] = [];
  for await (const e of stream) {
    seen.push(e);
    if (e.type === "text-delta") {
      expect(e.delta).toBe("First token");
      expect(e.outputTokens).toBeGreaterThan(0);
      break;
    }
  }
  
  expect(seen.some(e => e.type === "done")).toBe(false);
  finish();
  const rest = await collect(observe(id, seen.at(-1)!.sequence));
  expect(rest.at(-1)?.type).toBe("done");
  expect(rest.some(e => e.type === "text-delta")).toBe(false);
  const all = [...seen, ...rest];
  expect(all.map(e => e.sequence)).toEqual(all.map((_, i) => i + 1));
  await expect(collect(observe(id))).rejects.toThrow("event cursor expired");
  expect(requests).toHaveLength(1);
});

it("drains five concurrent streams without retaining handled token history", async () => {
  respond = async (request, response) => {
    begin("openai", response);
    for (let index = 0; index < 40; index++) {
      text("openai", response, `${request.body.model}:${index}😀 `);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    end("openai", response);
  };
  const outputs = await Promise.all(Array.from({ length: 5 }, async (_, index) => {
    const received: RustAgentLoopEvent[] = [];
    let id = "";
    for await (const current of streamRustAgentLoop({ ...input("openai"), model: `fixture-${index}` },
      AbortSignal.timeout(15_000), loop => { id = loop; loops.push(loop); })) received.push(current);
    expect(received.at(-1)?.type).toBe("done");
    expect(received.map(event => event.sequence)).toEqual(received.map((_, i) => i + 1));
    expect(received.filter(event => event.type === "text-delta").map(event => event.delta).join(""))
      .toBe(Array.from({ length: 40 }, (_, i) => `fixture-${index}:${i}😀 `).join(""));
    await expect(collect(observe(id))).rejects.toThrow("event cursor expired");
    return received;
  }));
  expect(outputs).toHaveLength(5);
  expect(requests).toHaveLength(5);
}, 20_000);

it("recovers unacknowledged text after an event socket disconnect without rerunning the model", async () => {
  respond = (_request, response) => {
    begin("openai", response);
    for (const delta of ["开头😀", "中间内容", "最后一段"]) text("openai", response, delta);
    end("openai", response);
  };
  const originalFetch = globalThis.fetch;
  const cursors: number[] = [];
  let severed = false;
  const patched = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    const response = await originalFetch(url, options);
    if (!String(url).includes("/agent-loop/events?")) return response;
    cursors.push(Number(new URL(String(url)).searchParams.get("after")));
    if (severed || !response.body) return response;
    const reader = response.body.getReader();
    let buffered = Buffer.alloc(0);
    let cutoff = false;
    return new Response(new ReadableStream({
      async pull(controller) {
        if (cutoff) { controller.error(new TypeError("fixture socket disconnected")); return; }
        const next = await reader.read();
        if (next.done) { controller.close(); return; }
        buffered = Buffer.concat([buffered, next.value]);
        let offset = 0;
        let newline: number;
        while ((newline = buffered.indexOf(10, offset)) !== -1) {
          const event = JSON.parse(buffered.subarray(offset, newline).toString());
          offset = newline + 1;
          if (event.type === "text-delta") {
            cutoff = true; severed = true;
            controller.enqueue(buffered.subarray(0, offset));
            await reader.cancel();
            return;
          }
        }
        if (offset) { controller.enqueue(buffered.subarray(0, offset)); buffered = buffered.subarray(offset); }
      },
      cancel() { return reader.cancel(); },
    }));
  });
  try {
    const received: RustAgentLoopEvent[] = [];
    for await (const current of streamRustAgentLoop(input("openai"), AbortSignal.timeout(10_000), id => { loops.push(id); }))
      received.push(current);
    expect(severed).toBe(true);
    expect(cursors).toHaveLength(2);
    expect(cursors[1]).toBeGreaterThan(0);
    expect(received.filter(event => event.type === "text-delta").map(event => event.delta).join(""))
      .toBe("开头😀中间内容最后一段");
    expect(received.map(event => event.sequence)).toEqual(received.map((_, i) => i + 1));
    expect(received.at(-1)?.type).toBe("done");
    expect(requests).toHaveLength(1);
  } finally { patched.mockRestore(); }
});

it.each(protocols)("%s preserves the assistant turn and accepts reordered, idempotent tool results", async protocol => {
  respond = (_request, response) => {
    begin(protocol, response);
    if (requests.length === 1) {
      reasoning(protocol, response); text(protocol, response, "Before tools.");
      tool(protocol, response, 0); tool(protocol, response, 1); end(protocol, response, true);
    } else { text(protocol, response, "Finished."); end(protocol, response); }
  };
  const id = await start(protocol);
  const stream = observe(id);
  let cursor = 0;
  const calls: RustAgentLoopEvent[] = [];
  const reasoningEvents: RustAgentLoopEvent[] = [];
  for await (const e of stream) {
    cursor = e.sequence!;
    if (e.type === "reasoning-delta") reasoningEvents.push(e);
    if (e.type === "tool-call") calls.push(e);
    if (calls.length === 2) break;
  }
  expect(calls.map(e => e.toolCallId)).toEqual(["call_0", "call_1"]);
  expect(reasoningEvents[0]?.thinkingTokens).toBeGreaterThan(0);
  expect((await post("/agent-loop/tool-result", { loopId: id, toolCallId: "unknown", result: {} })).status).toBe(409);
  for (const call of calls.toReversed()) {
    const payload = { loopId: id, toolCallId: call.toolCallId, result: { echoed: call.toolCallId } };
    expect((await post("/agent-loop/tool-result", payload)).status).toBe(200);
    expect((await post("/agent-loop/tool-result", payload)).status).toBe(200);
    expect((await post("/agent-loop/tool-result", { ...payload, result: "conflict" })).status).toBe(409);
  }
  const rest = await collect(observe(id, cursor));
  expect(rest.at(-1)?.type).toBe("done");
  expect(rest.filter(e => e.type === "step-started").map(e => e.step)).toEqual([2]);
  expect(requests).toHaveLength(2);
  expect(requests[1].url).toBe(protocol === "openai" ? "/v1/chat/completions" : protocol === "openai-responses" ? "/v1/responses" : "/v1/messages");
  const history = JSON.stringify(requests[1].body);
  expect(history).toContain("Before tools.");
  expect(history).toContain("Consider both tools.");
  expect(history).toContain('echoed');
  if (protocol === "anthropic") expect(history).toContain("signed-fixture");
  if (protocol === "openai-responses") expect(history).toContain("opaque-fixture");
});

it.each([undefined, 1])("continues beyond former step limits (legacy maxSteps=%s)", async maxSteps => {
  const rounds = maxSteps === undefined ? 40 : 260;
  respond = (_request, response) => {
    begin("openai", response);
    if (requests.length <= rounds) {
      chat(response, { tool_calls: [{ index: 0, id: `round-${requests.length}`, type: "function", function: { name: "echo", arguments: '{"value":"ok"}' } }] });
      end("openai", response, true);
    } else { text("openai", response, "Finished all requested work."); end("openai", response); }
  };
  const started = await post("/agent-loop/start", { ...input("openai"), maxSteps });
  expect(started.status).toBe(200);
  const { loopId } = await started.json(); loops.push(loopId);
  const events: RustAgentLoopEvent[] = [];
  for await (const event of observe(loopId, 0, 60_000)) {
    events.push(event);
    if (event.type === "tool-call") {
      expect((await post("/agent-loop/tool-result", { loopId, toolCallId: event.toolCallId, result: "ok" })).status).toBe(200);
    }
  }
  expect(events.filter(event => event.type === "error")).toEqual([]);
  expect(events.filter(event => event.type === "step-started")).toHaveLength(rounds + 1);
  expect(events.at(-1)?.type).toBe("done");
  expect(requests).toHaveLength(rounds + 1);
}, 60_000);

it("cancellation stops upstream and resolves only after the terminal event exists", async () => {
  let disconnected = false;
  respond = (_request, response) => {
    begin("openai", response); text("openai", response, "In progress");
    response.on("close", () => { disconnected = true; });
  };
  const id = await start("openai");
  let cursor = 0;
  for await (const e of observe(id)) { cursor = e.sequence!; if (e.type === "text-delta") break; }
  expect((await post("/agent-loop/cancel", { loopId: id })).status).toBe(200);
  const events = await collect(observe(id, cursor));
  expect(events.at(-1)?.type).toBe("cancelled");
  expect(events.some(e => e.type === "done")).toBe(false);
  await vi.waitFor(() => expect(disconnected).toBe(true));
});

it.each(protocols)("%s stops after two argument correction retries without executing malformed tools", async protocol => {
  respond = (_request, response) => { begin(protocol, response); tool(protocol, response, 0, '{"bad":'); end(protocol, response, true); };
  const events = await collect(observe(await start(protocol)));
  expect(events.at(-1)?.type).toBe("error");
  expect(events.at(-1)?.error).toContain("tool 'echo'");
  expect(events.at(-1)?.error).toContain("call_0");
  expect(events.at(-1)?.error).toContain("EOF while parsing a value at line 1 column 7");
  expect(events.some(e => e.type === "tool-call")).toBe(false);
  expect(requests).toHaveLength(3);
  expect(events.filter(e => e.type === "step-restarted")).toHaveLength(2);
});

it.each(protocols)("%s reissues a cut argument batch before delivering any tool from the batch", async protocol => {
  respond = (_request, response) => {
    begin(protocol, response);
    if (requests.length === 1) {
      text(protocol, response, "Discard this partial answer.");
      tool(protocol, response, 0);
      tool(protocol, response, 1, '{"value":"private-incomplete');
      end(protocol, response, true);
    } else if (requests.length === 2) {
      tool(protocol, response, 0, '{"value":"corrected"}');
      end(protocol, response, true);
    } else { text(protocol, response, "Finished."); end(protocol, response); }
  };
  const id = await start(protocol);
  const events: RustAgentLoopEvent[] = [];
  for await (const e of observe(id)) {
    events.push(e);
    if (e.type === "tool-call") {
      expect(e.input).toEqual({ value: "corrected" });
      expect((await post("/agent-loop/tool-result", { loopId: id, toolCallId: e.toolCallId, result: "ok" })).status).toBe(200);
    }
  }
  expect(events.at(-1)?.type).toBe("done");
  expect(events.filter(e => e.type === "tool-call")).toHaveLength(1);
  
  expect(events.filter(e => e.type === "step-restarted")).toHaveLength(0);
  const retry = JSON.stringify(requests[1].body);
  expect(retry).toContain("ended before its tool arguments were complete JSON");
  expect(retry).toContain("none of those calls were executed");
  expect(retry).not.toContain("output token limit");
  expect(retry).not.toContain("private-incomplete");
  expect(requests).toHaveLength(3);
});

it.each(protocols)("%s closes cut arguments that only lack their closing brackets", async protocol => {
  respond = (_request, response) => {
    begin(protocol, response);
    if (requests.length === 1) {
      
      tool(protocol, response, 0, '{"value":"ok"');
      end(protocol, response, true);
    } else { text(protocol, response, "Finished."); end(protocol, response); }
  };
  const id = await start(protocol);
  const events: RustAgentLoopEvent[] = [];
  for await (const e of observe(id)) {
    events.push(e);
    if (e.type === "tool-call") {
      expect(e.input).toEqual({ value: "ok" });
      expect((await post("/agent-loop/tool-result", { loopId: id, toolCallId: e.toolCallId, result: "ok" })).status).toBe(200);
    }
  }
  expect(events.filter(e => e.type === "tool-call")).toHaveLength(1);
  expect(events.filter(e => e.type === "step-restarted")).toHaveLength(0);
  expect(events.at(-1)?.type).toBe("done");
  expect(requests).toHaveLength(2);
});

it.each(protocols)("%s repairs literal control characters in long code tool arguments", async protocol => {
  respond = (_request, response) => {
    begin(protocol, response);
    if (requests.length === 1) {
      tool(protocol, response, 0, '{"content":"line one\nline two","path":"game.html"}');
      end(protocol, response, true);
    } else { text(protocol, response, "Finished."); end(protocol, response); }
  };
  const id = await start(protocol);
  const events: RustAgentLoopEvent[] = [];
  for await (const e of observe(id)) {
    events.push(e);
    if (e.type === "tool-call") {
      expect(e.input).toEqual({ content: "line one\nline two", path: "game.html" });
      expect((await post("/agent-loop/tool-result", { loopId: id, toolCallId: e.toolCallId, result: "ok" })).status).toBe(200);
    }
  }
  expect(events.at(-1)?.type).toBe("done");
  expect(events.filter(e => e.type === "step-restarted")).toHaveLength(0);
  expect(requests).toHaveLength(2);
});

it("does not retry unrelated provider failures as invalid arguments", async () => {
  respond = (_request, response) => {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "Invalid API key", type: "authentication_error" } }));
  };
  const events = await collect(observe(await start("openai")));
  expect(events.at(-1)?.type).toBe("error");
  expect(requests).toHaveLength(1);
  expect(events.some(e => e.type === "step-restarted")).toBe(false);
});

it("backs off and retries a model step instead of failing the session", async () => {
  respond = (_request, response) => {
    if (requests.length <= 2) {
      response.writeHead(503, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "upstream unavailable", type: "server_error" } }));
      return;
    }
    begin("openai", response);
    text("openai", response, "Recovered.");
    end("openai", response);
  };
  const started = await post("/agent-loop/start", { ...input("openai"), maxRetries: 1 });
  expect(started.status).toBe(200);
  const { loopId } = await started.json() as { loopId: string };
  loops.push(loopId);
  const events = await collect(observe(loopId, 0, 20_000));
  expect(events.at(-1)?.type).toBe("done");
  expect(events.some(event => event.type === "error")).toBe(false);
  expect(requests).toHaveLength(3);
  expect(events.filter(event => event.type === "step-restarted"))
    .toMatchObject([{ step: 1, reason: "upstream", maxRetries: 3 }]);
  expect(events.filter(event => event.type === "retry_status").map(event => event.retry?.phase))
    .toEqual(["waiting", "retrying", "exhausted", "waiting", "recovered"]);
}, 30_000);

async function crashAndRestartSidecar() {
  const generation = supervisor.generation;
  supervisor.process.kill("SIGKILL");
  await vi.waitFor(() => expect(supervisor.generation).toBeGreaterThan(generation), { timeout: 10_000 });
  await supervisor.waitUntilReady();
}

async function expectInterrupted(response: Promise<Response>) {
  const result = await response;
  expect(result.status).toBe(409);
  expect(await result.json()).toMatchObject({ code: "RUN_INTERRUPTED" });
}


it.each(protocols)("%s fences pending tool results after a sidecar crash and accepts a new run", async protocol => {
  respond = (_request, response) => {
    begin(protocol, response);
    if (requests.length === 1) {
      reasoning(protocol, response); text(protocol, response, "Before crash.");
      tool(protocol, response, 0); tool(protocol, response, 1); end(protocol, response, true);
    } else { text(protocol, response, "Recovered."); end(protocol, response); }
  };
  const id = await start(protocol, 1);
  let cursor = 0;
  const calls: RustAgentLoopEvent[] = [];
  for await (const e of observe(id)) {
    cursor = e.sequence!;
    if (e.type === "tool-call") calls.push(e);
    if (calls.length === 2) break;
  }
  const first = { loopId: id, toolCallId: "call_1", result: "saved before crash" };
  expect((await post("/agent-loop/tool-result", first)).status).toBe(200);
  
  expect((await post("/agent-loop/tool-result", first)).status).toBe(200);
  expect((await post("/agent-loop/tool-result", { ...first, result: "changed" })).status).toBe(409);
  await crashAndRestartSidecar();
  await expectInterrupted(post("/agent-loop/check", { loopId: id }));
  await expectInterrupted(post("/agent-loop/tool-result", first));
  await expectInterrupted(post("/agent-loop/resume", { ...input(protocol, 1), loopId: id }));
  await expectInterrupted(post("/agent-loop/tool-result", { loopId: id, toolCallId: "call_0", result: "after crash" }));
  await expect(collect(observe(id, cursor))).rejects.toMatchObject({ code: "RUN_INTERRUPTED" });
  expect(requests).toHaveLength(1);

  const next = await start(protocol);
  expect(next).not.toBe(id);
  const rest = await collect(observe(next));
  expect(rest.at(-1)?.type).toBe("done");
  expect(rest.filter(event => event.type === "text-delta").map(event => event.delta).join("")).toBe("Recovered.");
  expect(requests).toHaveLength(2);
  const history = JSON.stringify(requests[1].body);
  for (const discarded of ["Before crash.", "saved before crash", "after crash", "signed-fixture", "opaque-fixture"])
    expect(history).not.toContain(discarded);
}, 15_000);

it("rejects replay of expired terminal events after restart without restarting the provider", async () => {
  respond = (_request, response) => { begin("openai", response); text("openai", response, "Completed"); end("openai", response); };
  const id = await start("openai");
  const completed = await collect(observe(id));
  expect(completed.at(-1)?.type).toBe("done");
  await crashAndRestartSidecar();
  await expect(collect(observe(id))).rejects.toMatchObject({ code: "RUN_INTERRUPTED" });
  expect(requests).toHaveLength(1);
}, 15_000);

it("rejects resuming an interrupted model step without retrying the provider", async () => {
  respond = (_request, response) => {
    begin("openai", response);
    text("openai", response, requests.length === 1 ? "Incomplete attempt" : "Recovered answer");
    if (requests.length > 1) end("openai", response);
  };
  const id = await start("openai");
  let cursor = 0;
  for await (const e of observe(id)) {
    cursor = e.sequence!;
    if (e.type === "text-delta") break;
  }
  await crashAndRestartSidecar();
  await expectInterrupted(post("/agent-loop/resume", { ...input("openai"), loopId: id }));
  await expect(collect(observe(id, cursor))).rejects.toMatchObject({ code: "RUN_INTERRUPTED" });
  expect(requests).toHaveLength(1);
}, 15_000);

it("deduplicates concurrent starts and prevents re-executing the same request after restart", async () => {
  respond = (_request, response) => { begin("openai", response); text("openai", response, "One execution"); end("openai", response); };
  const request = { ...input("openai"), requestId: `start-${crypto.randomUUID()}` };
  const responses = await Promise.all([post("/agent-loop/start", request), post("/agent-loop/start", request)]);
  expect(responses.map(response => response.status)).toEqual([200, 200]);
  const [a, b] = await Promise.all(responses.map(response => response.json())) as Array<{ loopId: string }>;
  expect(a.loopId).toBe(b.loopId);
  loops.push(a.loopId);
  const completed = await collect(observe(a.loopId));
  expect(completed.at(-1)?.type).toBe("done");
  expect(requests).toHaveLength(1);
  expect((await post("/agent-loop/start", { ...request, model: "changed" })).status).toBe(400);
  const duplicate = await post("/agent-loop/start", request);
  expect(duplicate.status).toBe(200);
  expect(await duplicate.json()).toEqual({ loopId: a.loopId });
  await crashAndRestartSidecar();
  await expectInterrupted(post("/agent-loop/start", request));
  await expect(collect(observe(a.loopId))).rejects.toMatchObject({ code: "RUN_INTERRUPTED" });
  expect(requests).toHaveLength(1);
}, 15_000);

it("reports an interrupted owned stream even when the provider port survives restart", async () => {
  respond = (_request, response) => {
    begin("openai", response);
    text("openai", response, requests.length === 1 ? "Interrupted prefix" : "Recovered automatically");
    if (requests.length > 1) end("openai", response);
  };
  const originalPort = process.env.SYNAX_RUNTIME_PROVIDER_PORT;
  const events: RustAgentLoopEvent[] = [];
  let killed = false;
  const consume = async () => {
    for await (const event of streamRustAgentLoop(input("openai"), AbortSignal.timeout(10_000), id => { loops.push(id); })) {
      events.push(event);
      if (!killed && event.type === "text-delta") {
        killed = true;
        await crashAndRestartSidecar();
        expect(process.env.SYNAX_RUNTIME_PROVIDER_PORT).toBe(originalPort);
      }
    }
  };
  await expect(consume()).rejects.toMatchObject({ code: "RUN_INTERRUPTED" });
  expect(events.some(event => ["done", "step-restarted"].includes(event.type))).toBe(false);
  expect(events.filter(event => event.type === "text-delta").map(event => event.delta)).toEqual(["Interrupted prefix"]);
  expect(events.map(event => event.sequence)).toEqual(events.map((_, i) => i + 1));
  expect(requests).toHaveLength(1);
}, 15_000);

function largeHistory() {
  return [
    { role: "system", content: "Keep SYSTEM_RULE exactly." },
    { role: "user", content: "Preserve USER_REQUIREMENT exactly; do not infer approval." },
    { role: "assistant", content: "Earlier findings. ".repeat(900) },
    { role: "user", content: "Preserve SECOND_REQUIREMENT verbatim." },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "old-call", toolName: "echo", input: {} }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "old-call", output: "old tool evidence ".repeat(1500) }] },
    { role: "assistant", content: "Recent complete answer, preserve verbatim." },
    { role: "user", content: "LATEST_REQUIREMENT stays exactly." },
  ];
}

it.each(protocols)("%s compacts in Rust without losing pinned input or splitting tool exchanges", async protocol => {
  let summaries = 0;
  respond = (request, response) => {
    const summarizing = JSON.stringify(request.body).includes("You maintain a conversation checkpoint.");
    if (summarizing) summaries++;
    begin(protocol, response);
    text(protocol, response, summarizing ? "Earlier findings and evidence remain relevant. Work is unfinished." : "Final after checkpoint.");
    end(protocol, response);
  };
  const response = await post("/agent-loop/start", { ...input(protocol), prompt: largeHistory(),
    contextPolicy: { contextLimit: 3000, outputReserve: 128, keepRecentMessages: 2 } });
  expect(response.status).toBe(200);
  const { loopId } = await response.json() as { loopId: string };
  loops.push(loopId);
  const events = await collect(observe(loopId));
  expect(events.at(-1)?.type, JSON.stringify(events.at(-1))).toBe("done");
  expect(events.filter(event => event.type === "context-composition").at(-1)?.composition?.total).toBeLessThanOrEqual(2872);
  expect(summaries).toBeGreaterThan(1);
  const compacted = events.filter(event => event.type === "context-compacted");
  expect(compacted).toHaveLength(1);
  expect(compacted[0].compressedTokens).toBeLessThan(compacted[0].originalTokens!);
  expect(compacted[0].compressedTokens).toBeLessThanOrEqual(2872);
  expect(events.filter(event => event.type === "compaction-call-started")).toHaveLength(summaries);
  expect(events.filter(event => event.type === "compaction-call-finished")).toHaveLength(summaries);
  const finalBody = JSON.stringify(requests.at(-1)!.body);
  for (const required of ["SYSTEM_RULE", "USER_REQUIREMENT", "SECOND_REQUIREMENT", "LATEST_REQUIREMENT", "Recent complete answer"]) expect(finalBody).toContain(required);
  expect(finalBody).toContain("<context-summary>");
  expect(finalBody).not.toContain("old-call");
  expect(events.filter(event => event.type === "text-delta").map(event => event.delta).join("")).toBe("Final after checkpoint.");
}, 15_000);

it("blocks required context that cannot fit before any upstream request", async () => {
  respond = (_request, response) => { response.writeHead(500); response.end("Must not dispatch"); };
  const response = await post("/agent-loop/start", { ...input("openai"),
    prompt: [{ role: "user", content: "Required input ".repeat(5000) }],
    contextPolicy: { contextLimit: 1024, outputReserve: 128, keepRecentMessages: 2 } });
  const { loopId } = await response.json() as { loopId: string };
  loops.push(loopId);
  const events = await collect(observe(loopId));
  expect(events.at(-1)).toMatchObject({ type: "error", error: expect.stringContaining("context_blocked") });
  expect(requests).toHaveLength(0);
});

it.each(["empty", "truncated"])("retains history when the compaction summary is %s", async kind => {
  respond = (_request, response) => {
    begin("openai", response);
    if (kind === "truncated") text("openai", response, "Incomplete summary");
    boundedEnd("openai", response, kind === "truncated");
  };
  const response = await post("/agent-loop/start", { ...input("openai"), prompt: largeHistory(),
    contextPolicy: { contextLimit: 3000, outputReserve: 128, keepRecentMessages: 2 } });
  const { loopId } = await response.json() as { loopId: string };
  loops.push(loopId);
  const events = await collect(observe(loopId));
  expect(events.at(-1)).toMatchObject({ type: "error", error: expect.stringContaining("context compaction did not produce a complete execution") });
  expect(events.some(event => event.type === "context-compacted" || event.type === "done")).toBe(false);
  expect(requests).toHaveLength(1);
});

it("interrupts compaction after a crash without replaying summary chunks or continuing the model", async () => {
  let recover = false;
  let summaryCalls = 0;
  respond = (request, response) => {
    const summarizing = JSON.stringify(request.body).includes("You maintain a conversation checkpoint.");
    if (summarizing) summaryCalls++;
    begin("openai", response);
    if (summarizing && summaryCalls > 1 && !recover) return;
    text("openai", response, summarizing ? "Retained earlier evidence and next actions." : "Recovered final answer.");
    end("openai", response);
  };
  const events: RustAgentLoopEvent[] = [];
  const request = { ...input("openai"), prompt: largeHistory(),
    contextPolicy: { contextLimit: 3000, outputReserve: 128, keepRecentMessages: 2 } };
  let callsAtCrash = 0;
  const consume = async () => {
    for await (const event of streamRustAgentLoop(request, AbortSignal.timeout(15_000), id => { loops.push(id); })) {
      events.push(event);
      if (!recover && event.type === "compaction-call-finished") {
        await crashAndRestartSidecar();
        callsAtCrash = requests.length;
        recover = true;
      }
    }
  };
  await expect(consume()).rejects.toMatchObject({ code: "RUN_INTERRUPTED" });
  expect(recover).toBe(true);
  expect(events.some(event => ["done", "context-compacted", "text-delta"].includes(event.type))).toBe(false);
  expect(events.filter(event => event.type === "compaction-call-finished" && event.chunk === 1)).toHaveLength(1);
  expect(requests).toHaveLength(callsAtCrash);
  expect(requests.every(request => JSON.stringify(request.body).includes("You maintain a conversation checkpoint."))).toBe(true);
  expect(events.map(event => event.sequence)).toEqual(events.map((_, index) => index + 1));
}, 20_000);

it.each(protocols)("%s normalizes legacy dotted tool names at the Rust boundary and preserves dispatch", async protocol => {
  respond = (_request, response) => {
    const body = requests.at(-1)!.body as any;
    const name = protocol === "openai" ? body.tools[0].function.name : body.tools[0].name;
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Invalid tools[0].name: expected ^[a-zA-Z0-9_-]+$" } }));
      return;
    }
    begin(protocol, response);
    if (requests.length === 1) {
      tool(protocol, response, 0, '{"value":"safe"}', name); end(protocol, response, true);
    } else { text(protocol, response, "Completed with a valid wire name."); end(protocol, response); }
  };
  const request = { ...input(protocol), tools: [{ ...input(protocol).tools[0], name: "file.read" }] };
  const started = await post("/agent-loop/start", request);
  expect(started.status).toBe(200);
  const { loopId } = await started.json(); loops.push(loopId);
  const events = [];
  for await (const current of observe(loopId)) {
    events.push(current);
    if (current.type === "tool-call") {
      expect(current.toolName).toBe("file.read");
      expect(current.input).toEqual({ value: "safe" });
      expect((await post("/agent-loop/tool-result", { loopId, toolCallId: current.toolCallId, result: "read-only fixture" })).status).toBe(200);
    }
  }
  expect(events.at(-1)?.type, JSON.stringify(events.at(-1))).toBe("done");
  expect(requests).toHaveLength(2);
  const first = requests[0].body as any;
  const second = requests[1].body as any;
  const wireName = protocol === "openai" ? first.tools[0].function.name : first.tools[0].name;
  expect(wireName).not.toBe("file.read");
  expect(JSON.stringify(second)).toContain(wireName);
  expect(JSON.stringify(second)).not.toContain('"name":"file.read"');
});
