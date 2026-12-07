import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type * as configModule from "../config.js";
import type * as configStoreModule from "../../../infrastructure/runtime/config/config-store.js";

/**
 * `/ai-api/validate` is what the provider status dots are built on, so it runs
 * over real loopback HTTP: what goes on the wire, which key is sent, and how
 * each way of failing is named. The config store is redirected into a temp
 * sandbox first.
 */

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ai-api-validate-route-"));
process.env.DATA_ROOT = path.join(ROOT, "data");

const PROBE_PROVIDER_ID = "custom-api:probe";
const STORED_KEY = "sk-stored-abcdefghijklmnop";
const servers: http.Server[] = [];

let configRoutes: typeof configModule.configRoutes;
let updateGlobalConfig: typeof configStoreModule.updateGlobalConfig;

afterAll(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

afterEach(async () => {
  vi.useRealTimers();
  while (servers.length > 0) await closeServer(servers.pop()!);
});

// A cold import of the route module can exceed the default test timeout.
beforeAll(async () => {
  [configRoutes, updateGlobalConfig] = await Promise.all([
    import("../config.js").then((module) => module.configRoutes),
    import("../../../infrastructure/runtime/config/config-store.js").then((module) => module.updateGlobalConfig),
  ]);
  updateGlobalConfig(
    {
      providers: [
        {
          id: PROBE_PROVIDER_ID,
          label: "Probe",
          status: "live",
          kind: "api",
          caps: { canFollowUp: true, canCancel: true },
          models: [{ id: "probe-model", label: "probe-model", isDefault: true }],
        },
      ],
      providerConnections: {
        [PROBE_PROVIDER_ID]: {
          providerId: PROBE_PROVIDER_ID,
          baseUrl: "https://stored.invalid",
          apiKey: STORED_KEY,
          extra: { kind: "api", apiFormat: "openai", model: "probe-model" },
        },
      },
    },
    "test",
  );
}, 60_000);

async function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** A loopback port that was listening a moment ago, so connecting to it is refused. */
async function refusedPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

type Seen = { path: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> };
type Reply = { status: number; payload: unknown };

/**
 * A provider that records every request it receives and answers each with
 * `reply`. With `hold`, it never answers until `hold` settles.
 */
async function serveProvider(
  reply: Reply | ((request: Seen) => Reply),
  hold?: Promise<void>,
): Promise<{ baseUrl: string; received: Promise<void>; requests: Seen[] }> {
  const received = Promise.withResolvers<void>();
  const requests: Seen[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const request: Seen = {
      path: req.url ?? "",
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") ?? {},
    };
    requests.push(request);
    received.resolve();
    if (hold) await hold;
    const answer = typeof reply === "function" ? reply(request) : reply;
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(JSON.stringify(answer.payload));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received: received.promise,
    requests,
  };
}

async function validate(body: Record<string, unknown>): Promise<Response> {
  return configRoutes.request("http://localhost/ai-api/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const refused = { status: 400, payload: { error: { message: "max_tokens must be greater than thinking.budget_tokens" } } };

describe("ai api validate route", () => {
  it.each([
    {
      format: "openai",
      route: "/v1/chat/completions",
      key: ["authorization", "Bearer sk-explicit"],
      body: {
        model: "probe-model",
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 16,
        stream: false,
      },
    },
    {
      format: "openai-responses",
      route: "/v1/responses",
      key: ["authorization", "Bearer sk-explicit"],
      body: { model: "probe-model", input: "ping", max_output_tokens: 16 },
    },
    {
      format: "anthropic",
      route: "/v1/messages",
      key: ["x-api-key", "sk-explicit"],
      body: { model: "probe-model", max_tokens: 16, messages: [{ role: "user", content: "ping" }] },
    },
    {
      format: "jev",
      route: "/v1/systemone",
      key: ["authorization", "Bearer sk-explicit"],
      body: { model: "probe-model", state: "ping" },
    },
  ] as const)(
    "sends one minimal $format request under the version segment it adds",
    async ({ format, route, key, body }) => {
      const { baseUrl, requests } = await serveProvider({ status: 200, payload: { ok: true } });

      const response = await validate({ format, baseUrl, apiKey: "sk-explicit", model: "probe-model" });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true });
      expect(requests).toHaveLength(1);
      expect(requests[0].path).toBe(route);
      expect(requests[0].headers[key[0]]).toBe(key[1]);
      expect(requests[0].body).toMatchObject(body);
    },
  );

  it("asks Anthropic Messages again with a full-size answer when the tiny one is refused", async () => {
    // Like a relay that enables thinking with a 4096-token budget the cap must exceed.
    const { baseUrl, requests } = await serveProvider((request) =>
      (request.body.max_tokens as number) <= 4096 ? refused : { status: 200, payload: { ok: true } },
    );

    const response = await validate({ format: "anthropic", baseUrl, apiKey: "sk-explicit", model: "probe-model" });

    expect(await response.json()).toMatchObject({ ok: true });
    expect(requests.map((request) => request.body.max_tokens)).toEqual([16, 8192]);
  });

  it.each([
    { format: "openai", cap: "max_tokens", route: "/v1/chat/completions" },
    { format: "openai-responses", cap: "max_output_tokens", route: "/v1/responses" },
  ] as const)("asks $format again without the cap when the server refuses it", async ({ format, cap, route }) => {
    // Like OpenAI reasoning models, which refuse the legacy parameter outright.
    const { baseUrl, requests } = await serveProvider((request) =>
      cap in request.body ? refused : { status: 200, payload: { ok: true } },
    );

    const response = await validate({ format, baseUrl, apiKey: "sk-explicit", model: "probe-model" });

    expect(await response.json()).toMatchObject({ ok: true });
    expect(requests.map((request) => request.path)).toEqual([route, route]);
    expect(requests[1].body).not.toHaveProperty(cap);
  });

  it("sends the stored key of a saved provider when the request names only its id", async () => {
    const { baseUrl, requests } = await serveProvider({ status: 200, payload: {} });

    const response = await validate({
      providerId: PROBE_PROVIDER_ID,
      format: "openai",
      baseUrl,
      model: "probe-model",
    });

    expect(await response.json()).toMatchObject({ ok: true });
    expect(requests[0].headers.authorization).toBe(`Bearer ${STORED_KEY}`);
  });

  it("names a rejected key without asking again", async () => {
    const { baseUrl, requests } = await serveProvider({
      status: 401,
      payload: { error: { message: "invalid x-api-key" } },
    });

    const response = await validate({ format: "anthropic", baseUrl, apiKey: "sk-wrong", model: "probe-model" });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error: "认证失败 (401)" });
    expect(requests).toHaveLength(1);
  });

  it.each(["127.0.0.1", "localhost"])("names a %s provider that refuses the connection", async (host) => {
    const port = await refusedPort();

    const response = await validate({
      format: "openai",
      baseUrl: `http://${host}:${port}`,
      apiKey: "sk-explicit",
      model: "probe-model",
    });

    expect(response.status).toBe(400);
    // `localhost` is refused on two addresses at once, and Node reports that with only a code.
    expect(await response.json()).toEqual({
      ok: false,
      error: expect.stringMatching(/^无法连接: .*ECONNREFUSED/),
    });
  });

  it("names a provider that never answers", async () => {
    const { baseUrl, received } = await serveProvider({ status: 200, payload: {} }, new Promise<void>(() => {}));

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pending = validate({ format: "openai", baseUrl, apiKey: "sk-explicit", model: "probe-model" });
      // The route arms its 15s timer before it sends, so the provider has the request by now.
      await received;
      await vi.advanceTimersByTimeAsync(15_000);

      const response = await pending;
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, error: "连接超时 (15s)" });
    } finally {
      vi.useRealTimers();
    }
  });
});
