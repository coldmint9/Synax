import { describe, expect, it } from "vitest";
import { emitSessionLive, isAgentSessionParentMessage } from "./agent-session-protocol.js";

describe("agent session protocol", () => {
  it("accepts a late Computer Use connection for a running worker", () => {
    expect(
      isAgentSessionParentMessage({
        type: "runtime:cua-connection",
        connection: null,
      }),
    ).toBe(true);
    expect(
      isAgentSessionParentMessage({
        type: "runtime:cua-connection",
        connection: {
          generation: "g",
          command: "/usr/bin/node",
          args: [],
          environment: [],
        },
      }),
    ).toBe(true);
  });

  it("still rejects messages outside the parent protocol", () => {
    expect(
      isAgentSessionParentMessage({ type: "synax:cua-connection-request" }),
    ).toBe(false);
    expect(isAgentSessionParentMessage(null)).toBe(false);
  });
});

describe("worker session live forwarding", () => {
  it("forwards compaction terminal events to the API process", () => {
    const sent: Array<{ event: { type: string } }> = [];
    const env = process.env.SYNAX_AGENT_SESSION_CHILD;
    const originalSend = process.send;
    const originalConnected = Object.getOwnPropertyDescriptor(process, "connected");
    process.env.SYNAX_AGENT_SESSION_CHILD = "1";
    Object.defineProperty(process, "connected", { value: true, configurable: true });
    (process as unknown as { send: (message: unknown) => void }).send = message => {
      sent.push(message as { event: { type: string } });
    };
    try {
      emitSessionLive("ars_forward", {
        type: "context_compacted", stepId: "stp", originalTokens: 10, compressedTokens: 2, messageCount: 1,
      });
      emitSessionLive("ars_forward", { type: "context_compaction_failed", error: "summary failed" });
      expect(sent.map(message => message.event.type)).toEqual([
        "context_compacted", "context_compaction_failed",
      ]);
    } finally {
      if (originalSend) process.send = originalSend;
      else delete (process as unknown as { send?: unknown }).send;
      if (originalConnected) Object.defineProperty(process, "connected", originalConnected);
      else delete (process as unknown as { connected?: unknown }).connected;
      if (env === undefined) delete process.env.SYNAX_AGENT_SESSION_CHILD;
      else process.env.SYNAX_AGENT_SESSION_CHILD = env;
    }
  });
});
