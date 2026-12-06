import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { gatewayBackgroundBackend } from "./background-terminal.js";
import { createWorkspaceProvider } from "./index.js";
import {
  collect,
  makeWorkspace,
  openSession,
  removeWorkspace,
  terminalResult,
  testCall,
  testContext,
} from "./__tests__/fixtures.js";

interface Recorded {
  method: string;
  url: string;
  authorization: string | undefined;
  body: unknown;
}

async function host(
  respond: (record: Recorded) => { status?: number; body?: unknown },
): Promise<{ origin: string; requests: Recorded[]; close: () => Promise<void> }> {
  const requests: Recorded[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const record: Recorded = {
        method: request.method ?? "",
        url: request.url ?? "",
        authorization: request.headers.authorization as string | undefined,
        body: raw ? JSON.parse(raw) : undefined,
      };
      requests.push(record);
      const answered = respond(record);
      response.writeHead(answered.status ?? 200, { "content-type": "application/json" });
      response.end(JSON.stringify(answered.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

describe("gateway background backend", () => {
  it("starts the same Bash command through the gateway with or without a background flag", async () => {
    const api = await host(() => ({
      status: 201,
      body: { terminalId: "term_bg", pid: 4242 },
    }));
    cleanup = api.close;
    const workspaceRoot = makeWorkspace();
    const provider = createWorkspaceProvider({
      includePython: false,
      background: gatewayBackgroundBackend({ origin: api.origin, token: "control-token" }),
    });
    const sessionId = "s_background_bash";
    try {
      await openSession(provider, sessionId, workspaceRoot);
      const command = "sleep 1 &";
      for (const input of [{ command }, { command, background: true }]) {
        const context = testContext({ sessionId, workspaceRoot });
        const events = await collect(provider.execute(testCall("bash", input, context), context));
        expect(terminalResult(events)).toMatchObject({
          isError: false,
          result: {
            result: {
              terminalId: "term_bg",
              commandTaskId: expect.stringMatching(/^cmd_/),
              background: true,
            },
          },
        });
      }
      expect(api.requests).toMatchObject(
        Array.from({ length: 2 }, () => ({
          method: "POST",
          url: "/gateway/background/start",
          body: { sessionId, command },
        })),
      );
    } finally {
      await provider.closeSession?.(sessionId);
      removeWorkspace(workspaceRoot);
    }
  });

  it("asks the gateway callback for a service terminal", async () => {
    const api = await host(() => ({
      status: 201,
      body: { terminalId: "term_bg", pid: 4242 },
    }));
    cleanup = api.close;

    const backend = gatewayBackgroundBackend({
      origin: api.origin,
      token: "control-token",
    });
    const handle = await backend.start({
      sessionId: "s1",
      command: "npm run dev",
      cwd: "/work/app",
    });

    expect(handle).toEqual({ terminalId: "term_bg", pid: 4242 });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.method).toBe("POST");
    expect(api.requests[0]?.url).toBe("/gateway/background/start");
    expect(api.requests[0]?.authorization).toBe("Bearer control-token");
    expect(api.requests[0]?.body).toEqual({
      sessionId: "s1",
      command: "npm run dev",
      cwd: "/work/app",
    });
  });

  it("stops the terminal through the same callback", async () => {
    const api = await host(() => ({ body: { ok: true } }));
    cleanup = api.close;

    const backend = gatewayBackgroundBackend({
      origin: api.origin,
      token: "control-token",
    });
    await backend.stop({
      sessionId: "s1",
      handle: { terminalId: "term_bg", pid: 1 },
    });

    expect(api.requests.at(-1)?.url).toBe("/gateway/background/stop");
    expect(api.requests.at(-1)?.body).toEqual({
      sessionId: "s1",
      terminalId: "term_bg",
    });
  });

  it("surfaces the gateway's refusal instead of a fake handle", async () => {
    const api = await host(() => ({
      status: 409,
      body: { error: "Session not found." },
    }));
    cleanup = api.close;

    const backend = gatewayBackgroundBackend({ origin: api.origin, token: "t" });
    await expect(
      backend.start({ sessionId: "s1", command: "npm run dev" }),
    ).rejects.toThrow("Session not found.");
  });

  it("refuses a non-local origin before any request", () => {
    expect(() =>
      gatewayBackgroundBackend({ origin: "https://example.com", token: "t" }),
    ).toThrow("terminal host is not available");
  });
});
