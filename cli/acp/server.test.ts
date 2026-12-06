import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { describe, expect, it, vi } from "vitest";
import type { RuntimeClient } from "../../services/local-node/modules/agent-runtime/runtime-protocol.js";
import { serveAcp } from "./server.js";

function connection(runtime: Partial<RuntimeClient>) {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const done = serveAcp(
    runtime as RuntimeClient,
    async () => "s1",
    input,
    output,
  );
  const send = (method: string, params: object, id?: number) =>
    input.write(JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n");
  const next = async () => JSON.parse((await lines.next()).value);
  const open = async () => {
    send("initialize", { protocolVersion: 1 }, 0);
    expect((await next()).result.protocolVersion).toBe(1);
    send("session/new", { cwd: process.cwd(), mcpServers: [] }, 1);
    expect((await next()).result.sessionId).toBe("s1");
  };
  return {
    send,
    next,
    respond: (id: string, result: object) =>
      input.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n"),
    open,
    close: async () => {
      input.end();
      await done;
      output.end();
    },
  };
}

const prompt = { sessionId: "s1", prompt: [{ type: "text", text: "hello" }] };
describe("ACP stdio", () => {
  it("delivers only the finished reply from the submitted run before end_turn", async () => {
    const conn = connection({
      submitRun: vi.fn().mockResolvedValue({ run: { id: "r1" } }),
      observeRun: async function* () {},
      getRun: vi.fn().mockResolvedValue({ status: "completed" }),
      listMessages: vi.fn().mockResolvedValue({
        items: [
          { runId: "other", role: "assistant", content: "old" },
          { runId: "r1", role: "assistant", content: "你好" },
          {
            runId: "r1",
            role: "assistant",
            content: "draft",
            metadata: { partial: true },
          },
        ],
      }),
    });
    await conn.open();
    conn.send("session/prompt", prompt, 2);
    expect(await conn.next()).toMatchObject({
      method: "session/update",
      params: {
        sessionId: "s1",
        update: { content: { type: "text", text: "你好" } },
      },
    });
    expect(await conn.next()).toMatchObject({
      id: 2,
      result: { stopReason: "end_turn" },
    });
    await conn.close();
  });

  it("cancels a turn during admission and rejects overlap", async () => {
    const admission =
      Promise.withResolvers<Awaited<ReturnType<RuntimeClient["submitRun"]>>>();
    const cancelSession = vi.fn();
    const conn = connection({
      submitRun: () => admission.promise,
      cancelSession,
    });
    await conn.open();
    conn.send("session/prompt", prompt, 2);
    conn.send("session/prompt", prompt, 3);
    expect((await conn.next()).error.code).toBe(-32051);
    conn.send("session/cancel", { sessionId: "s1" });
    conn.send("unknown", {}, 4);
    await conn.next();
    admission.resolve({ run: { id: "r1" }, reused: false } as never);
    expect(await conn.next()).toMatchObject({
      id: 2,
      result: { stopReason: "cancelled" },
    });
    expect(cancelSession).toHaveBeenCalledWith("s1", "r1");
    await conn.close();
  });

  it("returns the client decision to the original permission", async () => {
    const cancelSession = vi.fn();
    const replyPermission = vi.fn();
    const conn = connection({
      submitRun: vi.fn().mockResolvedValue({ run: { id: "r1" } }),
      observeRun: async function* () {
        yield {
          type: "permission_requested",
          payload: { permission: { id: "p1" } },
        } as never;
      },
      listPermissions: vi.fn().mockResolvedValue({
        items: [{ id: "p1", runId: "r1", reason: "allow?" }],
      }),
      listToolCalls: vi.fn().mockResolvedValue({ items: [] }),
      replyPermission,
      getRun: vi.fn().mockResolvedValue({ status: "completed" }),
      listMessages: vi.fn().mockResolvedValue({ items: [] }),
      cancelSession,
    });
    await conn.open();
    conn.send("session/prompt", prompt, 2);
    const permission = await conn.next();
    expect(permission.method).toBe("session/request_permission");
    conn.respond(permission.id, {
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect((await conn.next()).result.stopReason).toBe("refusal");
    expect(replyPermission).toHaveBeenCalledWith("s1", "p1", "reject");
    await conn.close();
  });
});
