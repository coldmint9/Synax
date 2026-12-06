import http from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAgentRuntimeFixtures } from "../../../modules/agent-runtime/__tests__/agent-runtime-fixtures.js";
import { agentSessionRuntime } from "../../../modules/agent-runtime/session-runtime.js";
import { agentRuntimeStore } from "../../../modules/agent-runtime/session-store.js";

const mockCreateGatewayStream = vi.fn();
const fixture = vi.hoisted(() => ({ baseUrl: "" }));
let provider: http.Server;

vi.mock("../../../infrastructure/llm-runtime/provider-check.js", () => ({
  assertLlmProviderConfigured: vi.fn(),
}));

vi.mock("../../../infrastructure/llm-runtime/gateway.js", () => ({
  createGatewayStream: (...args: unknown[]) => mockCreateGatewayStream(...args),
  createGatewayStreamForSelection: (...args: unknown[]) =>
    mockCreateGatewayStream(...args),
  resolveGatewaySelection: vi.fn(async () => ({
    providerId: "fixture",
    modelId: "model",
    apiFormat: "openai",
    provider: {
      id: "fixture",
      label: "Fixture",
      models: [],
      npm: "@ai-sdk/openai-compatible",
      env: [],
    },
    modelDef: { id: "model", label: "Model" },
    config: {
      providerId: "fixture",
      apiKey: "local",
      baseUrl: fixture.baseUrl,
    },
  })),
}));

function textStream(message: string) {
  return {
    fullStream: (async function* () {
      yield { type: "text-delta", id: "txt", text: message };
      yield { type: "finish-step", finishReason: "stop", usage: {} };
      yield { type: "finish", finishReason: "stop", totalUsage: {} };
    })(),
  };
}


function hangingStream(message: string) {
  return {
    fullStream: (async function* () {
      yield { type: "text-delta", id: "txt", text: message };
      await new Promise(() => {});
    })(),
  };
}

interface SseFrame {
  event: string;
  data: string;
  id?: string;
}

function sseFrames(body: string): SseFrame[] {
  return body
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => ({
      event: /^event: (.+)$/m.exec(block)?.[1] ?? "message",
      data: /^data:(?: (.*))?$/m.exec(block)?.[1] ?? "",
      id: /^id: (.+)$/m.exec(block)?.[1],
    }));
}

async function submitTurn(sessionId: string) {
  const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
  const accepted = await agentRuntimeRoutes.request(
    `http://localhost/sessions/${sessionId}/runs`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "stream this",
        requestId: crypto.randomUUID(),
        mode: "turn",
      }),
    },
  );
  const body = (await accepted.json()) as {
    run: { id: string; metadata: Record<string, unknown> };
  };
  expect(accepted.status, JSON.stringify(body)).toBe(202);
  return body.run;
}

async function waitForTerminal(sessionId: string, runId: string) {
  const { runtimeFacade } = await import(
    "../../../modules/agent-runtime/sidecar/runtime-facade.js"
  );
  const deadline = Date.now() + 15_000;
  for (;;) {
    const snapshot = await runtimeFacade.uiSnapshotAuthoritative(sessionId);
    if (
      snapshot.run?.id === runId &&
      snapshot.run.status !== "running" &&
      snapshot.run.status !== "queued"
    )
      return snapshot.run;
    if (Date.now() >= deadline)
      throw new Error(
        `run did not reach a terminal state: ${snapshot.run?.status}`,
      );
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function waitForRunning(sessionId: string, runId: string) {
  const { runtimeFacade } = await import(
    "../../../modules/agent-runtime/sidecar/runtime-facade.js"
  );
  const deadline = Date.now() + 15_000;
  for (;;) {
    const snapshot = await runtimeFacade.uiSnapshotAuthoritative(sessionId);
    if (snapshot.run?.id === runId && snapshot.run.status === "running")
      return snapshot.run;
    if (Date.now() >= deadline)
      throw new Error(
        `run did not start: ${snapshot.run?.status}`,
      );
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const TERMINAL_CHUNKS = ["run_finished", "run_completed", "run_failed", "done"];

async function openRealtimeStream(
  sessionId: string,
  runId: string,
  cursor?: number,
) {
  const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
  const response = await agentRuntimeRoutes.request(
    `http://localhost/sessions/${sessionId}/runs/${runId}/stream?realtime=1`,
    cursor === undefined
      ? undefined
      : { headers: { "Last-Event-ID": String(cursor) } },
  );
  return { response, frames: sseFrames(await response.text()) };
}

function streamedRecords(frames: SseFrame[]) {
  const records: Array<{
    sequence: number;
    previousSequence?: number;
    sessionId: string;
    runId: string;
    chunk: { type: string; delta?: string };
    state: Record<string, unknown>;
  }> = [];
  for (const frame of frames) {
    if (frame.event !== "message" || frame.data === "[DONE]") continue;
    try {
      records.push(JSON.parse(frame.data));
    } catch {
      
    }
  }
  return records;
}

describe("run realtime stream for engine runs", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetAgentRuntimeFixtures();
    provider = http.createServer(async (request, response) => {
      request.resume();
      await new Promise<void>((resolve) => request.on("end", resolve));
      const source = await mockCreateGatewayStream();
      response.writeHead(200, { "content-type": "text/event-stream" });
      const base = {
        id: "realtime-fixture",
        object: "chat.completion.chunk",
        model: "model",
        created: 0,
      };
      const send = (delta: unknown, finish: string | null = null) =>
        response.write(
          `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
        );
      for await (const event of source.fullStream as AsyncGenerator<{
        type: string;
        text?: string;
        finishReason?: string;
      }>) {
        if (event.type === "text-delta") send({ content: event.text });
        if (event.type === "reasoning-delta") send({ reasoning_content: event.text });
        if (event.type === "finish")
          send({}, event.finishReason === "tool-calls" ? "tool_calls" : "stop");
      }
      response.end("data: [DONE]\n\n");
    });
    await new Promise<void>((resolve) =>
      provider.listen(0, "127.0.0.1", resolve),
    );
    fixture.baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    const { runCoordinator } = await import(
      "../../../modules/agent-runtime/run-coordinator.js"
    );
    for (const session of agentRuntimeStore.listSessions({ limit: Infinity })) {
      if (session.activeRunId)
        await runCoordinator.interrupt(session.id, "Route test cleanup");
    }
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  });

  it("serves an engine run's live records with their resumable ids", async () => {
    vi.stubEnv("SYNAX_SESSION_ENGINE", "rust");
    mockCreateGatewayStream.mockResolvedValueOnce(textStream("engine says hi"));
    const session = agentSessionRuntime.create({
      projectId: "p1",
      workDir: process.cwd(),
      profileId: "executor",
      prompt: "Engine realtime",
    });
    await agentRuntimeStore.flushSession(session.id);

    const run = await submitTurn(session.id);
    expect(run.metadata.sessionEngine).toBe("rust");
    await waitForTerminal(session.id, run.id);

    const { response, frames } = await openRealtimeStream(session.id, run.id);
    expect(response.status).toBe(200);
    expect(frames.some((frame) => frame.event === "realtime_reset")).toBe(
      false,
    );

    const records = streamedRecords(frames);
    let cursor = 0;
    records.forEach((record) => {
      expect(record.previousSequence ?? record.sequence - 1).toBe(cursor);
      cursor = record.sequence;
      expect(record.sessionId).toBe(session.id);
      expect(record.runId).toBe(run.id);
      expect(record.chunk).toBeTruthy();
      expect(record.state).toBeTruthy();
    });
    expect(
      records.some((record) => record.chunk.type === "message_delta"),
    ).toBe(true);
    expect(TERMINAL_CHUNKS).toContain(records.at(-1)?.chunk.type);
    expect(frames.at(-1)?.data).toBe("[DONE]");

    
    const ids = frames
      .filter((frame) => frame.event === "message" && frame.data !== "[DONE]")
      .map((frame) => Number(frame.id));
    expect(ids).toEqual(records.map((record) => record.sequence));
  }, 30_000);

  it("resumes an engine run from the client's run-local cursor", async () => {
    vi.stubEnv("SYNAX_SESSION_ENGINE", "rust");
    mockCreateGatewayStream.mockResolvedValueOnce(textStream("resume me"));
    const session = agentSessionRuntime.create({
      projectId: "p1",
      workDir: process.cwd(),
      profileId: "executor",
      prompt: "Engine realtime resume",
    });
    await agentRuntimeStore.flushSession(session.id);

    const run = await submitTurn(session.id);
    await waitForTerminal(session.id, run.id);
    const full = streamedRecords((await openRealtimeStream(session.id, run.id)).frames);
    const cursor = full[1].sequence;
    const resumed = await openRealtimeStream(session.id, run.id, cursor);

    expect(resumed.frames.some(frame => frame.event === "realtime_gap" || frame.event === "realtime_reset")).toBe(false);
    const tail = streamedRecords(resumed.frames);
    expect(tail.map(record => record.sequence)).toEqual(full.slice(2).map(record => record.sequence));
    expect(tail.at(-1)?.chunk).toEqual(full.at(-1)?.chunk);
    expect(resumed.frames.at(-1)?.data).toBe("[DONE]");
  }, 30_000);

  it("streams engine records while the run is still active", async () => {
    vi.stubEnv("SYNAX_SESSION_ENGINE", "rust");
    mockCreateGatewayStream.mockResolvedValueOnce(hangingStream("live token"));
    const session = agentSessionRuntime.create({
      projectId: "p1",
      workDir: process.cwd(),
      profileId: "executor",
      prompt: "Engine realtime live",
    });
    await agentRuntimeStore.flushSession(session.id);

    const run = await submitTurn(session.id);
    await waitForRunning(session.id, run.id);

    const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await agentRuntimeRoutes.request(
        `http://localhost/sessions/${session.id}/runs/${run.id}/stream?realtime=1`,
        { signal: controller.signal },
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      while (!text.includes('"message_delta"')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
      controller.abort();
      await reader.cancel().catch(() => {});

      const frames = sseFrames(text);
      expect(frames.some((frame) => frame.event === "realtime_reset")).toBe(
        false,
      );
      const records = streamedRecords(frames);
      expect(records.length).toBeGreaterThan(0);
      expect(records[0]).toMatchObject({
        sequence: 1,
        runId: run.id,
        sessionId: session.id,
      });
      expect(
        records.some((record) => record.chunk.type === "message_delta"),
      ).toBe(true);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }, 30_000);

  it("continues on the same stream after the Rust ring has evicted the start of a live run", async () => {
    const finish = Promise.withResolvers<void>();
    mockCreateGatewayStream.mockResolvedValueOnce({
      fullStream: (async function* () {
        yield { type: "reasoning-delta", text: "thinking\n".repeat(300) };
        await finish.promise;
        yield { type: "text-delta", text: "reply after the gap" };
        yield { type: "finish" };
      })(),
    });
    const session = agentSessionRuntime.create({
      projectId: "p1",
      workDir: process.cwd(),
      profileId: "executor",
      prompt: "Expired live ring",
    });
    await agentRuntimeStore.flushSession(session.id);

    const run = await submitTurn(session.id);
    const { runtimeFacade } = await import("../../../modules/agent-runtime/sidecar/runtime-facade.js");
    try {
      await vi.waitFor(async () => {
        const snapshot = await runtimeFacade.sessionTail({
          sessionId: session.id, runId: run.id, after: 0, textAfter: 0,
        });
        expect(snapshot.resumeAfter).toBeGreaterThan(0);
      }, { timeout: 10_000 });
      const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
      const response = await agentRuntimeRoutes.request(
        `http://localhost/sessions/${session.id}/runs/${run.id}/stream?realtime=1`,
        { signal: AbortSignal.timeout(12_000) },
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let body = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        body += decoder.decode(value, { stream: true });
        if (body.includes("event: realtime_gap")) finish.resolve();
      }

      const frames = sseFrames(body);
      const gap = frames.find(frame => frame.event === "realtime_gap")!;
      expect(Number(gap?.id)).toBeGreaterThan(0);
      expect(frames.some(frame => frame.event === "realtime_reset")).toBe(false);
      const records = streamedRecords(frames);
      expect(records[0].sequence).toBe(Number(gap.id) + 1);
      expect(records.map(record => record.chunk.delta ?? "").join("")).toContain("reply after the gap");
      expect(frames.at(-1)?.data).toBe("[DONE]");
    } finally {
      finish.resolve();
    }
  }, 30_000);
});
