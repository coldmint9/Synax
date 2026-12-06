import http from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAgentRuntimeFixtures } from "../../../modules/agent-runtime/__tests__/agent-runtime-fixtures.js";
import { agentSessionRuntime } from "../../../modules/agent-runtime/session-runtime.js";
import { agentRuntimeStore } from "../../../modules/agent-runtime/session-store.js";

const mockCreateGatewayStream = vi.fn();
const fixture = vi.hoisted(() => ({
  baseUrl: "",
  inputModalities: undefined as ("text" | "image")[] | undefined,
}));
let provider: http.Server;
const received: Array<{
  messages: unknown[];
  tools?: Array<{ function: { name: string } }>;
}> = [];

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
    modelDef: { id: "model", label: "Model", inputModalities: fixture.inputModalities },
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


function hangingStream() {
  return {
    fullStream: (async function* () {
      yield { type: "text-delta", id: "txt", text: "working" };
      await new Promise(() => {});
    })(),
  };
}

async function waitFor(
  sessionId: string,
  predicate: (run: { id?: string; status: string } | null | undefined) => boolean,
) {
  const { runtimeFacade } = await import(
    "../../../modules/agent-runtime/sidecar/runtime-facade.js"
  );
  const deadline = Date.now() + 15_000;
  for (;;) {
    const snapshot = await runtimeFacade.uiSnapshotAuthoritative(sessionId);
    if (predicate(snapshot.run)) return snapshot;
    if (Date.now() >= deadline)
      throw new Error(`engine run did not reach the expected state: ${snapshot.run?.status}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function waitForTerminal(sessionId: string, runId: string) {
  const snapshot = await waitFor(
    sessionId,
    (run) =>
      run?.id === runId && run.status !== "running" && run.status !== "queued",
  );
  return snapshot.run!;
}

describe("rust session engine routes", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    received.length = 0;
    fixture.inputModalities = undefined;
    vi.stubEnv("SYNAX_SESSION_ENGINE", "rust");
    await resetAgentRuntimeFixtures();
    provider = http.createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof received[number];
      received.push(body);
      const source = await mockCreateGatewayStream(body);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const base = {
        id: "engine-fixture",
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
        toolCall?: { name: string; args: unknown };
      }>) {
        if (event.type === "text-delta") send({ content: event.text });
        if (event.toolCall) {
          send({ tool_calls: [{
            index: 0,
            id: "call_attachment_read",
            type: "function",
            function: { name: event.toolCall.name, arguments: JSON.stringify(event.toolCall.args) },
          }] });
        }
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
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  });

  it("routes a submit to the sidecar session engine and settles it durably", async () => {
    mockCreateGatewayStream.mockResolvedValueOnce(textStream("engine says hi"));
    const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
    const session = agentSessionRuntime.create({
      projectId: "p1",
      workDir: process.cwd(),
      profileId: "executor",
      prompt: "Engine routing",
    });
    await agentRuntimeStore.flushSession(session.id);

    const accepted = await agentRuntimeRoutes.request(
      `http://localhost/sessions/${session.id}/runs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "hello engine",
          requestId: crypto.randomUUID(),
          mode: "turn",
        }),
      },
    );
    expect(accepted.status).toBe(202);
    const { run } = (await accepted.json()) as {
      run: { id: string; status: string; metadata: Record<string, unknown> };
    };
    expect(run.metadata.sessionEngine).toBe("rust");
    expect(typeof run.metadata.engineLoopId).toBe("string");

    const settled = await waitForTerminal(session.id, run.id);
    expect(settled.status).toBe("completed");

    const { runtimeFacade } = await import(
      "../../../modules/agent-runtime/sidecar/runtime-facade.js"
    );
    const messages = (await runtimeFacade.listMessageHistory(
      session.id,
    )) as Array<{ role: string; content: string }>;
    expect(
      messages.map((message) => `${message.role}:${message.content}`),
    ).toContain("assistant:engine says hi");
  }, 30_000);

  it.each(["text", "image"] as const)("reads the %s attachment only after the model calls the tool", async (type) => {
    if (type === "image") fixture.inputModalities = ["text", "image"];
    const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
    const { runtimeAssetRoutes } = await import("../runtime-assets.js");
    const { runtimeFacade } = await import("../../../modules/agent-runtime/sidecar/runtime-facade.js");
    const session = agentSessionRuntime.create({
      projectId: "p1",
      workDir: process.cwd(),
      profileId: "executor",
      prompt: "Attachment routing",
    });
    await agentRuntimeStore.flushSession(session.id);

    const hiddenText = "这段附件正文只允许在调用 media.read 后出现";
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const attachment = type === "text"
      ? new File([hiddenText], "粘贴文本.txt", { type: "text/plain" })
      : new File([Uint8Array.from(Buffer.from(png, "base64"))], "capture.png", { type: "image/png" });
    const hiddenPayload = type === "text" ? hiddenText : png;
    const upload = async (file: File) => {
      const form = new FormData();
      form.set("projectId", session.projectId);
      form.set("file", file);
      const response = await runtimeAssetRoutes.request("/", { method: "POST", body: form });
      expect(response.status).toBe(201);
      return (await response.json()).asset as { id: string };
    };
    const uploaded = await upload(attachment);
    const binary = await upload(new File([new Uint8Array([0, 255, 1, 2])], "archive.bin"));
    mockCreateGatewayStream.mockImplementationOnce((body: typeof received[number]) => ({
      fullStream: (async function* () {
        const name = body.tools?.find((tool) => tool.function.name.startsWith("media_read"))?.function.name;
        if (!name) {
          yield { type: "finish", finishReason: "stop" };
          return;
        }
        yield { type: "tool-call", toolCall: { name, args: { assetId: uploaded.id } } };
        yield { type: "finish", finishReason: "tool-calls" };
      })(),
    }));
    mockCreateGatewayStream.mockResolvedValueOnce(textStream("read complete"));

    const contentParts = [
      { type: type === "text" ? "file" : "image", assetId: uploaded.id },
      { type: "file", assetId: binary.id },
    ];
    const accepted = await agentRuntimeRoutes.request(
      `http://localhost/sessions/${session.id}/runs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: crypto.randomUUID(), mode: "turn", contentParts }),
      },
    );
    const body = await accepted.json();
    expect(accepted.status, JSON.stringify(body)).toBe(202);
    expect((await waitForTerminal(session.id, body.run.id)).status).toBe("completed");
    expect(received[0]?.tools?.map((tool) => tool.function.name)).toContain("media_read");
    expect(received).toHaveLength(2);
    const opening = JSON.stringify(received[0].messages);
    expect(opening).toContain(uploaded.id);
    expect(opening).toContain(binary.id);
    expect(opening).toContain(attachment.name);
    expect(opening).not.toContain(hiddenPayload);
    expect(opening).not.toContain("AP8BAg==");
    expect(JSON.stringify(received[1].messages)).toContain(hiddenPayload);

    const messages = await runtimeFacade.listMessageHistory(session.id) as Array<{
      role: string;
      contentParts?: unknown[];
    }>;
    expect(messages.find(({ role }) => role === "user")?.contentParts).toEqual(
      contentParts.map((part) => expect.objectContaining(part)),
    );
  }, 30_000);

  it("cancels the engine loop when the session is stopped", async () => {
    mockCreateGatewayStream.mockResolvedValueOnce(hangingStream());
    const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
    const session = agentSessionRuntime.create({
      projectId: "p1",
      workDir: process.cwd(),
      profileId: "executor",
      prompt: "Engine cancel",
    });
    await agentRuntimeStore.flushSession(session.id);

    const accepted = await agentRuntimeRoutes.request(
      `http://localhost/sessions/${session.id}/runs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "keep working",
          requestId: crypto.randomUUID(),
          mode: "turn",
        }),
      },
    );
    const acceptedBody = await accepted.json();
    expect(accepted.status, JSON.stringify(acceptedBody)).toBe(202);
    const { run } = acceptedBody as { run: { id: string } };
    await waitFor(session.id, (current) => current?.status === "running");

    const stopped = await agentRuntimeRoutes.request(
      `http://localhost/sessions/${session.id}/cancel`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: run.id }),
      },
    );
    const stoppedBody = await stopped.json();
    expect(stopped.status, JSON.stringify(stoppedBody)).toBe(200);

    const settled = await waitForTerminal(session.id, run.id);
    expect(["interrupted", "cancelled"]).toContain(settled.status);
    const { runtimeFacade } = await import(
      "../../../modules/agent-runtime/sidecar/runtime-facade.js"
    );
    const snapshot = await runtimeFacade.uiSnapshotAuthoritative(session.id);
    expect(snapshot.session.activeRunId ?? null).toBeNull();
    expect(snapshot.session.status).not.toBe("running");
  }, 30_000);
});
