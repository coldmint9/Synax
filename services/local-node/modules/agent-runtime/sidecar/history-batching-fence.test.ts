import { describe, expect, it, vi } from "vitest";
import { RuntimeFacade } from "./runtime-facade.js";
import type { RuntimeSidecarClient } from "./sidecar-client.js";

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));


const neverFires = { setTimeout: () => 0, clearTimeout: () => {} };

const events = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    type: "event",
    event: { id: `ev_${index}`, sessionId: "s", type: "thought_delta" },
  }));

const windowReply = {
  messages: [],
  runs: [],
  steps: [],
  toolCalls: [],
  events: [],
  permissions: [],
  removed: [],
  historyWindow: { revision: 1, epoch: 1, generation: 1, incremental: false },
};

function facadeWith(historyCommand: ReturnType<typeof vi.fn>): RuntimeFacade {
  return new RuntimeFacade(
    () => ({ historyCommand }) as unknown as RuntimeSidecarClient,
    { schedule: neverFires },
  );
}

describe("deferred stream projection commits", () => {
  it("publishes a burst as one append when the fence runs", async () => {
    const historyCommand = vi.fn(async () => encode({}));
    const facade = facadeWith(historyCommand);

    await facade.persistStreamHistory("s", events(3) as never, undefined, { defer: true });
    expect(historyCommand).not.toHaveBeenCalled();

    await facade.flushHistoryEntities("s");

    expect(historyCommand).toHaveBeenCalledTimes(1);
    const [input] = historyCommand.mock.calls[0] as unknown as [
      { operation: string; payload: { objects: unknown[]; ifAbsent?: boolean } },
    ];
    expect(input.operation).toBe("append_entities");
    expect(input.payload.objects).toHaveLength(3);
    expect(input.payload.ifAbsent).toBe(true);
  });

  it("still sends a user message immediately", async () => {
    const historyCommand = vi.fn(async () => encode({}));
    const facade = facadeWith(historyCommand);

    await facade.persistStreamHistory(
      "s",
      [{ type: "message", message: { id: "m1", sessionId: "s", role: "user" } }] as never,
      undefined,
      { defer: true },
    );

    expect(historyCommand).toHaveBeenCalledTimes(1);
  });

  it("lands the queued window before a read of the same session", async () => {
    const historyCommand = vi.fn(async (input: { operation: string }) =>
      encode(input.operation === "object_value_chunk" ? { text: '{"id":"m","content":"hi"}' } : windowReply),
    );
    const facade = facadeWith(historyCommand);

    await facade.persistStreamHistory("s", events(2) as never, undefined, { defer: true });
    await facade.historyWindowAuthoritative("s");

    const operations = historyCommand.mock.calls.map(([input]) => (input as { operation: string }).operation);
    expect(operations[0]).toBe("append_entities");
    expect(operations).toContain("history_sync");
  });

  it("fails the fence once a deferred window was abandoned", async () => {
    const historyCommand = vi.fn(async () => {
      throw new Error("sidecar down");
    });
    const onAbandon = vi.fn();
    const facade = new RuntimeFacade(
      () => ({ historyCommand }) as unknown as RuntimeSidecarClient,
      { schedule: neverFires, maxAttempts: 1, onAbandon },
    );

    await facade.persistStreamHistory("s", events(2) as never, undefined, { defer: true });
    await expect(facade.flushHistoryEntities("s")).rejects.toThrow("sidecar down");
    expect(onAbandon).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "s", lostEntities: 2 }));

    
    await expect(facade.flushHistoryEntities("s")).rejects.toMatchObject({
      code: "HISTORY_PERSISTENCE_DEGRADED",
    });
    expect(facade.historyPersistenceDegradation("s")).toMatchObject({ entityIds: ["ev_0", "ev_1"] });
  });
});
