





import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(async () => "token-1\n") };
});

import {
  createTerminalHostClient,
  FlowTerminalHostError,
  leasePath,
  secretAnswerPath,
} from "../terminal-host-client.js";

const ORIGIN = "http://127.0.0.1:4321";
const previousOrigin = process.env.SYNAX_TERMINAL_HOST_ORIGIN;

function reply(status: number, body: unknown = { ok: true }): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.SYNAX_TERMINAL_HOST_ORIGIN = ORIGIN;
  fetchMock = vi.fn(async () => reply(200));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (previousOrigin === undefined) delete process.env.SYNAX_TERMINAL_HOST_ORIGIN;
  else process.env.SYNAX_TERMINAL_HOST_ORIGIN = previousOrigin;
});

function call(): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init };
}

describe("terminal card actions reach the host routes", () => {
  it("takes the lease at /api/terminal-use/sessions/:id/lease", async () => {
    await createTerminalHostClient().lease("tu_1", "take", "session-1");
    const { url, init } = call();
    expect(url).toBe(`${ORIGIN}${leasePath("tu_1")}`);
    expect(url).toBe(`${ORIGIN}/api/terminal-use/sessions/tu_1/lease`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ action: "take" });
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer token-1");
    
    expect(headers["X-Synax-MCP-Session"]).toBe("session-1");
  });

  it("hands the lease back with action release", async () => {
    await createTerminalHostClient().lease("tu_1", "release", "session-1");
    expect(JSON.parse(String(call().init.body))).toEqual({ action: "release" });
  });

  it("answers the open form at /api/terminal-use/sessions/:id/secret/answer", async () => {
    const secret = { formId: "form_1", ivB64: "aXY=", ctB64: "Y3Q=" };
    await createTerminalHostClient().answerSecret("tu_1", secret, "session-1");
    const { url, init } = call();
    expect(url).toBe(`${ORIGIN}${secretAnswerPath("tu_1")}`);
    expect(url).toBe(`${ORIGIN}/api/terminal-use/sessions/tu_1/secret/answer`);
    
    expect(JSON.parse(String(init.body))).toEqual({ formId: "form_1", ivB64: "aXY=", ctB64: "Y3Q=" });
  });

  it("escapes the session id in the path", () => {
    expect(leasePath("tu 1/x")).toBe("/api/terminal-use/sessions/tu%201%2Fx/lease");
    expect(secretAnswerPath("tu 1")).toBe("/api/terminal-use/sessions/tu%201/secret/answer");
  });

  it("carries the host's refusal code instead of a generic failure", async () => {
    fetchMock.mockResolvedValueOnce(reply(404, { code: "NOT_FOUND", error: "Terminal session is gone." }));
    await expect(createTerminalHostClient().lease("tu_1", "take", "session-1")).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Terminal session is gone.",
    });
    fetchMock.mockResolvedValueOnce(reply(400, { code: "INVALID_INPUT", error: "That form expired." }));
    await expect(createTerminalHostClient().lease("tu_1", "take", "session-1")).rejects.toMatchObject({
      code: "VALIDATION",
    });
    fetchMock.mockResolvedValueOnce(reply(500, { error: "boom" }));
    const failure = createTerminalHostClient().lease("tu_1", "take", "session-1");
    await expect(failure).rejects.toBeInstanceOf(FlowTerminalHostError);
    await expect(failure).rejects.toMatchObject({ code: "FAILED" });
  });
});
