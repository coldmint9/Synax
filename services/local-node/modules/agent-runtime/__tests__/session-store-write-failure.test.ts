import { expect, it } from "vitest";
import { AgentRuntimeStore } from "../session-store.js";


function queue(store: AgentRuntimeStore, sessionId: string, action: () => Promise<void>): void {
  (store as unknown as { queue(id: string, action: () => Promise<void>): void }).queue(sessionId, action);
}

it("keeps a failed write for the caller that acts on it when a best-effort flush only peeks", async () => {
  const store = new AgentRuntimeStore();
  queue(store, "s", async () => {
    throw new Error("sidecar down");
  });

  await expect(store.flushSession("s", { preserveFailure: true })).rejects.toThrow("sidecar down");
  
  await expect(store.flushSession("s")).rejects.toThrow("sidecar down");
  await expect(store.flushSession("s")).resolves.toBeUndefined();
});

it("reports every failed session from a global flush", async () => {
  const store = new AgentRuntimeStore();
  queue(store, "a", async () => {
    throw new Error("a down");
  });
  queue(store, "b", async () => {
    throw new Error("b down");
  });

  await expect(store.flush()).rejects.toBeInstanceOf(AggregateError);
  await expect(store.flush()).resolves.toBeUndefined();
});
