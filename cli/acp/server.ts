import { isAbsolute } from "node:path";
import { runTurn, TurnError } from "./runtime-turn.js";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { RuntimeClient } from "../../services/local-node/modules/agent-runtime/runtime-protocol.js";

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function serveAcp(
  client: RuntimeClient,
  createSession: (cwd: string) => Promise<string>,
  input: Readable,
  output: Writable,
): Promise<void> {
  const sessions = new Set<string>();
  const turns = new Map<string, AbortController>();
  const pending = new Set<Promise<void>>();
  const ids = new Set<string | number>();
  let nextPermission = 0;
  const approvals = new Map<string, (result: unknown) => void>();
  let initialized = false;
  const send = (frame: object) =>
    output.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");

  async function dispatch(method: string, params: Record<string, unknown>) {
    if (method === "initialize") {
      if (typeof params.protocolVersion !== "number")
        throw new RpcError(-32602, "Expected protocolVersion.");
      initialized = true;
      return { protocolVersion: 1, agentCapabilities: {}, authMethods: [] };
    }
    if (!initialized)
      throw new RpcError(-32050, "Initialize the connection first.");
    if (method === "session/new") {
      if (
        typeof params.cwd !== "string" ||
        !isAbsolute(params.cwd) ||
        !Array.isArray(params.mcpServers) ||
        params.mcpServers.length
      )
        throw new RpcError(
          -32602,
          "Expected absolute cwd and empty mcpServers.",
        );
      const sessionId = await createSession(params.cwd);
      sessions.add(sessionId);
      return { sessionId };
    }
    if (method !== "session/prompt")
      throw new RpcError(-32601, "Method not found.");
    const { sessionId, prompt } = params;
    if (typeof sessionId !== "string" || !sessions.has(sessionId))
      throw new RpcError(-32602, "Unknown session.");
    if (
      !Array.isArray(prompt) ||
      !prompt.every(
        (part) =>
          object(part) && part.type === "text" && typeof part.text === "string",
      )
    )
      throw new RpcError(-32602, "Expected text content blocks.");
    const message = prompt.map((part) => part.text).join("\n");
    if (!message.trim()) throw new RpcError(-32602, "Prompt is empty.");
    if (turns.has(sessionId))
      throw new RpcError(-32051, "Session has an active turn.");
    const controller = new AbortController();
    turns.set(sessionId, controller);
    try {
      return await runTurn(
        client,
        sessionId,
        message,
        controller.signal,
        (text) =>
          send({
            method: "session/update",
            params: {
              sessionId,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text },
              },
            },
          }),
        (toolCallId, title) =>
          new Promise((resolve) => {
            const id = "permission-" + ++nextPermission;
            const signal = controller.signal;
            const abort = () => finish("cancelled");
            function finish(choice: "once" | "reject" | "cancelled") {
              approvals.delete(id);
              signal.removeEventListener("abort", abort);
              resolve(choice);
            }
            if (signal.aborted) return abort();
            signal.addEventListener("abort", abort, { once: true });
            approvals.set(id, (result) => {
              const outcome =
                object(result) && object(result.outcome) ? result.outcome : {};
              if (
                outcome.outcome === "selected" &&
                (outcome.optionId === "once" || outcome.optionId === "reject")
              )
                finish(outcome.optionId);
              else finish("cancelled");
            });
            send({
              id,
              method: "session/request_permission",
              params: {
                sessionId,
                toolCall: { toolCallId, title },
                options: [
                  { optionId: "once", name: "仅允许这次", kind: "allow_once" },
                  { optionId: "reject", name: "拒绝", kind: "reject_once" },
                ],
              },
            });
          }),
      );
    } finally {
      turns.delete(sessionId);
    }
  }

  async function receive(line: string) {
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: "Parse error." } });
      return;
    }
    if (
      object(frame) &&
      frame.jsonrpc === "2.0" &&
      !("method" in frame) &&
      ("result" in frame || "error" in frame)
    ) {
      if (typeof frame.id === "string") approvals.get(frame.id)?.(frame.result);
      return;
    }
    if (
      !object(frame) ||
      frame.jsonrpc !== "2.0" ||
      typeof frame.method !== "string" ||
      ("id" in frame &&
        typeof frame.id !== "number" &&
        typeof frame.id !== "string")
    ) {
      send({ id: null, error: { code: -32600, message: "Invalid request." } });
      return;
    }
    const { id, method, params = {} } = frame;
    if (id === undefined) {
      if (
        method === "session/cancel" &&
        object(params) &&
        typeof params.sessionId === "string"
      )
        turns.get(params.sessionId)?.abort();
      return;
    }
    if (typeof id !== "string" && typeof id !== "number") return;
    if (ids.has(id)) {
      send({ id, error: { code: -32600, message: "Duplicate request ID." } });
      return;
    }
    ids.add(id);
    try {
      if (!object(params))
        throw new RpcError(-32602, "Expected object params.");
      send({ id, result: await dispatch(method, params) });
    } catch (error) {
      send({
        id,
        error: {
          code:
            error instanceof RpcError
              ? error.code
              : error instanceof TurnError
                ? -32052
                : -32603,
          message: error instanceof Error ? error.message : "Runtime error.",
        },
      });
    } finally {
      ids.delete(id);
    }
  }
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const task = receive(line);
      pending.add(task);
      void task.finally(() => pending.delete(task));
    }
  } finally {
    for (const controller of turns.values()) controller.abort();
    await Promise.all(pending);
  }
}
