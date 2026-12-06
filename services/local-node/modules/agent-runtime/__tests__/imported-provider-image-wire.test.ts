import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRustOpenAI } from "../../../../test-fixtures/rust-provider.js";
import { createDefaultGlobalConfig } from "../../../infrastructure/runtime/config/config-defaults.js";
import { resolveLlmSelection } from "../../../infrastructure/llm-runtime/resolver.js";
import { executePipeline } from "../../../infrastructure/llm-runtime/pipeline.js";
import type {
  LlmGatewayMessage,
  ResolvedModelSelection,
} from "../../../infrastructure/llm-runtime/types.js";
import { createAsset } from "../media-assets.js";
import { nativeInputCapabilities } from "../media-capabilities.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const bytes = PNG.toString("base64");
const MODEL = "smoke-vision";

type Protocol = "openai" | "openai-responses" | "anthropic";


type WireBody = { messages: Array<{ content: unknown[] }> };


function makeUpstream(providerId: string) {
  const captured: Array<{ path: string; body: WireBody }> = [];
  const upstream = createRustOpenAI({
    apiKey: "fixture",
    name: providerId,
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      captured.push({ path, body: JSON.parse(String(init?.body)) as WireBody });
      if (path.endsWith("/messages"))
        return Response.json({
          id: "msg_smoke",
          type: "message",
          role: "assistant",
          model: MODEL,
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      if (path.endsWith("/responses"))
        return Response.json({
          id: "resp_smoke",
          object: "response",
          created_at: 1,
          model: MODEL,
          status: "completed",
          output: [
            {
              type: "message",
              id: "msg_smoke",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: "ok", annotations: [] }],
            },
          ],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        });
      return Response.json({
        id: "chat_smoke",
        object: "chat.completion",
        created: 1,
        model: MODEL,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "ok" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    },
  });
  return { upstream, captured };
}


function selection(
  providerId: string,
  apiFormat: Protocol,
  baseUrl: string,
): ResolvedModelSelection {
  const globalConfig = structuredClone(createDefaultGlobalConfig());
  globalConfig.providers.push({
    id: providerId,
    label: "Imported smoke",
    kind: "api",
    status: "live",
    caps: { canFollowUp: true, canCancel: true },
    models: [
      {
        id: MODEL,
        label: MODEL,
        isDefault: true,
        inputModalities: ["text", "image"],
        outputModalities: ["text"],
      },
    ],
  });
  globalConfig.providerConnections[providerId] = {
    providerId,
    apiKey: "fixture",
    baseUrl,
    extra: { model: MODEL, apiFormat },
  };
  return resolveLlmSelection({
    catalog: { providers: [], source: "snapshot", fetchedAt: "" },
    globalConfig,
    purpose: "agent",
    modelOverride: `${providerId}/${MODEL}`,
  });
}

let assetId = "";


function attachment(): LlmGatewayMessage[] {
  return [
    {
      role: "user",
      content: [
        { type: "text", text: "描述这张图 / Describe this image" },
        {
          type: "file",
          data: new URL(`synax-asset:${assetId}`),
          mediaType: "image/png",
        },
      ],
    },
  ];
}

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  assetId = (await createAsset("p1", "smoke.png", PNG, "image/png")).id;
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("sending an attached PNG to an imported provider", () => {
  it("carries the image in the Chat Completions request", async () => {
    const { upstream, captured } = makeUpstream("custom-api:ccsw-chat");
    const endpoint = await upstream.chat(MODEL).request();
    const chosen = selection("custom-api:ccsw-chat", "openai", endpoint.baseUrl!);
    
    expect(nativeInputCapabilities(chosen).modalities).toEqual(["text", "image"]);
    await executePipeline(
      { projectId: "p1", purpose: "agent", messages: attachment() },
      chosen,
      { kind: "text" },
    );
    const body = captured.at(-1)!.body;
    expect(body.messages.at(-1)!.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "text" }),
        expect.objectContaining({
          type: "image_url",
          image_url: expect.objectContaining({
            url: `data:image/png;base64,${bytes}`,
          }),
        }),
      ]),
    );
  });

  
  async function captureRequest(
    providerId: string,
    apiFormat: Protocol,
    pathSuffix: string,
  ) {
    const { upstream, captured } = makeUpstream(providerId);
    const endpoint = await upstream.languageModel(MODEL, apiFormat).request();
    const chosen = selection(providerId, apiFormat, endpoint.baseUrl!);
    expect(nativeInputCapabilities(chosen).modalities).toEqual(["text", "image"]);
    const controller = new AbortController();
    const pending = executePipeline(
      { projectId: "p1", purpose: "agent", messages: attachment() },
      chosen,
      { kind: "text" },
      controller.signal,
    ).catch(() => undefined);
    for (let attempt = 0; attempt < 250; attempt += 1) {
      if (captured.some((entry) => String(entry.path).endsWith(pathSuffix))) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const body = captured.find((entry) =>
      String(entry.path).endsWith(pathSuffix),
    )?.body;
    controller.abort();
    await pending;
    expect(body, `${pathSuffix} was never requested`).toBeDefined();
    return JSON.stringify(body);
  }

  it("carries the image in the Responses request", { timeout: 30_000 }, async () => {
    const wire = await captureRequest(
      "custom-api:ccsw-responses",
      "openai-responses",
      "/responses",
    );
    expect(wire).toContain('"input_image"');
    expect(wire).toContain(`data:image/png;base64,${bytes}`);
  });

  it("carries the image in the Anthropic request", { timeout: 30_000 }, async () => {
    const wire = await captureRequest(
      "custom-api:ccsw-anthropic",
      "anthropic",
      "/messages",
    );
    expect(wire).toContain('"type":"image"');
    expect(wire).toContain('"media_type":"image/png"');
    expect(wire).toContain(bytes);
  });
});
