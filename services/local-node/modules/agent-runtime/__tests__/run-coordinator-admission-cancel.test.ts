import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RunCoordinator, runCoordinator } from "../run-coordinator.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { runtimeFacade } from "../sidecar/runtime-facade.js";
import { runtimeClient } from "../sidecar/runtime-repository.js";
import { withSessionWorkspaceLock } from "../session-workspace-lock.js";
import { executorInput, resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  vi.spyOn(runtimeFacade, "sessionEngineAvailable").mockResolvedValue(true);
});
afterEach(() => vi.restoreAllMocks());

it("does not start admission for a pre-cancelled supervision", async () => {
  const coordinator = new RunCoordinator();
  const controller = new AbortController();
  controller.abort(new Error("Parent cancelled"));
  const prepare = vi.spyOn(runtimeFacade, "ensureUiProjection");
  await expect(coordinator.submitAsync("not-created", {}, "cancelled", "turn", { signal: controller.signal }))
    .rejects.toThrow("Parent cancelled");
  expect(prepare).not.toHaveBeenCalled();
});

it("does not admit a cancelled request after the workspace lock becomes available", async () => {
  const session = agentSessionRuntime.create(executorInput);
  await store.flush();
  const coordinator = new RunCoordinator(), controller = new AbortController();
  const entered = deferred(), release = deferred();
  const lock = withSessionWorkspaceLock(session.id, async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  const admit = vi.spyOn(runtimeFacade, "admitExecution");
  const pending = coordinator.submitAsync(session.id, { message: "Task" }, "cancelled-in-lock", "turn", { signal: controller.signal });
  const rejected = expect(pending).rejects.toThrow("Parent cancelled");
  controller.abort(new Error("Parent cancelled"));
  release.resolve();
  await lock;
  await rejected;
  expect(admit).not.toHaveBeenCalled();
  expect((await runtimeClient().snapshot(session.id)).activeRunId).toBeFalsy();
});

it("checks cancellation again after asynchronous run preparation", async () => {
  const session = agentSessionRuntime.create(executorInput);
  await store.flush();
  const coordinator = new RunCoordinator(), controller = new AbortController();
  const entered = deferred(), release = deferred();
  const head = runtimeFacade.historyHeadAuthoritative.bind(runtimeFacade);
  vi.spyOn(runtimeFacade, "historyHeadAuthoritative").mockImplementationOnce(async id => {
    const result = await head(id);
    entered.resolve();
    await release.promise;
    return result;
  });
  const admit = vi.spyOn(runtimeFacade, "admitExecution");
  const pending = coordinator.submitAsync(session.id, { message: "Task" }, "cancelled-in-prepare", "turn", { signal: controller.signal });
  const rejected = expect(pending).rejects.toThrow("Parent cancelled");
  try {
    await entered.promise;
    controller.abort(new Error("Parent cancelled"));
  } finally { release.resolve(); }
  await rejected;
  expect(admit).not.toHaveBeenCalled();
});
