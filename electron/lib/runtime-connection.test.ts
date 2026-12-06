import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AccessTokenCache, RuntimeConnectionBroker, validateRuntimeConnectionRequest } from "./runtime-connection.js";

async function tokenFile(text = "secret\n"): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "synax-runtime-connection-"));
  const file = path.join(root, "runtime-access-token");
  await writeFile(file, text);
  return file;
}

function ticketResponse(): Response {
  return new Response(JSON.stringify({ transport: "rust", ticket: {} }), { status: 200 });
}

describe("runtime connection broker", () => {
  it("rejects malformed renderer requests before touching the backend", () => {
    expect(() => validateRuntimeConnectionRequest({ sessionId: "", clientId: "c", snapshot: true })).toThrow();
    expect(() => validateRuntimeConnectionRequest({ sessionId: "s", clientId: "c", snapshot: "yes" })).toThrow();
  });

  it("reads the access token once for consecutive handshakes", async () => {
    const file = await tokenFile();
    const tokens = new AccessTokenCache(file);
    const fetch = vi.fn(async () => ticketResponse());
    const broker = new RuntimeConnectionBroker({ tokenFile: file, port: async () => 4321, fetch });
    await broker.connection({ sessionId: "s", clientId: "c", snapshot: true });
    await broker.connection({ sessionId: "s", clientId: "c", snapshot: false });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await tokens.read()).toBe("secret");
  });

  it("serialises concurrent handshakes so a ticket is never handed out twice", async () => {
    const file = await tokenFile();
    
    
    
    let active = 0;
    let maxActive = 0;
    let issued = 0;
    const fetch = vi.fn(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      active -= 1;
      issued += 1;
      return new Response(JSON.stringify({ transport: "rust", ticket: { token: `ticket-${issued}` } }), { status: 200 });
    });
    const broker = new RuntimeConnectionBroker({ tokenFile: file, port: async () => 4321, fetch });
    const [first, second] = await Promise.all([
      broker.connection({ sessionId: "s", clientId: "c", snapshot: true }),
      broker.connection({ sessionId: "s", clientId: "c", snapshot: true }),
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);
    expect(first).not.toBe(second);
    
    
    const tokenOf = (value: unknown) => (value as { ticket?: { token?: string } }).ticket?.token;
    expect(tokenOf(first)).toBeDefined();
    expect(tokenOf(first)).not.toBe(tokenOf(second));
  });

  it("mints a fresh ticket on the handshake after a failure", async () => {
    const file = await tokenFile();
    let failing = true;
    const broker = new RuntimeConnectionBroker({ tokenFile: file, port: async () => 4321,
      fetch: async () => (failing ? new Response("no", { status: 503 }) : ticketResponse()) });
    await expect(broker.connection({ sessionId: "s", clientId: "c", snapshot: true })).rejects.toThrow();
    await new Promise((resolve) => { setTimeout(resolve, 1_100); });
    failing = false;
    await expect(broker.connection({ sessionId: "s", clientId: "c", snapshot: true })).resolves.toBeTruthy();
  });

  it("backs off after a failed handshake", async () => {
    const file = await tokenFile();
    const failing = new RuntimeConnectionBroker({ tokenFile: file, port: async () => 4321,
      fetch: async () => new Response("no", { status: 503 }) });
    await expect(failing.connection({ sessionId: "s", clientId: "c", snapshot: true })).rejects.toThrow();
    await expect(failing.connection({ sessionId: "s", clientId: "c", snapshot: true })).rejects.toThrow(/backing off/);
  });
});
