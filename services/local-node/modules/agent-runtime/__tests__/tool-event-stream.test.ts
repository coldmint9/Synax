import { expect, it } from "vitest";
import { toolEventStream } from "../backends/tool-event-stream.js";
import type { RustAgentLoopEvent } from "../rust-agent-loop-client.js";

function deferred() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }

it("finishes an independent read before a slow read and fences ACKs until both settle", async () => {
  const slow = deferred(); const fast = deferred(); const finish = deferred();
  async function* events(): AsyncGenerator<RustAgentLoopEvent> {
    yield { type: "tool-call", toolName: "file.read", toolCallId: "slow", sequence: 1 };
    yield { type: "tool-call", toolName: "file.read", toolCallId: "fast", sequence: 2 };
    await finish.promise;
    yield { type: "done", sequence: 3 };
  }
  const order: string[] = []; const progress = { through: 0 };
  const stream = toolEventStream(events(), { progress, shouldStop: () => false, abort: finish.resolve,
    execute: async event => {
      if (event.toolCallId === "slow") await slow.promise;
      order.push(event.toolCallId!);
      if (event.toolCallId === "fast") fast.resolve();
    },
  });
  const consuming = (async () => { for await (const _item of stream) {  } })();
  await fast.promise;
  expect(order).toEqual(["fast"]); expect(progress.through).toBe(0);
  slow.resolve(); finish.resolve(); await consuming;
  expect(order).toEqual(["fast", "slow"]); expect(progress.through).toBe(3);
});

it("runs delegations of one step in parallel", async () => {
  const both = deferred(); const release = deferred(); let active = 0;
  async function* events(): AsyncGenerator<RustAgentLoopEvent> {
    yield { type: "tool-call", toolName: "subagent.delegate", toolCallId: "a", sequence: 1 };
    yield { type: "tool-call", toolName: "subagent.delegate", toolCallId: "b", sequence: 2 };
  }
  const consuming = (async () => {
    for await (const _item of toolEventStream(events(), { shouldStop: () => false, abort: () => {},
      execute: async () => { active++; if (active === 2) both.resolve(); await release.promise; active--; },
    })) {  }
  })();
  await both.promise; release.resolve(); await consuming;
  expect(active).toBe(0);
});

it.each([
  ['file.read', 'file.write'],
  ['git.merge.worker.read', 'git.merge.worker.resolveBatch'],
  ['git.merge.worker.packet', 'git.merge.worker.next'],
])("bounds %s calls and places writes behind an exclusive barrier", async (readTool, writeTool) => {
  const started = deferred(); const release = deferred(); let active = 0; let peak = 0; const order: string[] = [];
  async function* events(): AsyncGenerator<RustAgentLoopEvent> {
    for (const [index, name] of [readTool, readTool, writeTool, readTool].entries())
      yield { type: "tool-call", toolName: name, toolCallId: String(index), sequence: index + 1 };
  }
  const consuming = (async () => {
    for await (const _item of toolEventStream(events(), { shouldStop: () => false, abort: () => {}, concurrency: 2,
      execute: async event => {
        active++; peak = Math.max(peak, active);
        if (event.toolName === writeTool) expect(active).toBe(1);
        if (event.toolCallId === "0" || event.toolCallId === "1") { if (active === 2) started.resolve(); await release.promise; }
        order.push(event.toolCallId!); active--;
      },
    })) {  }
  })();
  await started.promise; expect(peak).toBe(2); release.resolve(); await consuming;
  expect(order).toEqual(["0", "1", "2", "3"]);
});

it("holds new readers behind a waiting writer even when it declares sharing", async () => {
  const releaseRead = deferred(); const releaseWrite = deferred();
  const order: string[] = [];
  async function* events(): AsyncGenerator<RustAgentLoopEvent> {
    yield { type: "tool-call", toolName: "custom.read", toolCallId: "r1", sequence: 1 };
    yield { type: "tool-call", toolName: "custom.write", toolCallId: "w", sequence: 2 };
    yield { type: "tool-call", toolName: "custom.read", toolCallId: "r2", sequence: 3 };
  }
  const consuming = (async () => {
    for await (const _item of toolEventStream(events(), {
      shouldStop: () => false, abort: () => {}, concurrency: 4,
      
      isShared: event => event.toolName === "custom.read",
      execute: async event => {
        order.push(event.toolCallId!);
        if (event.toolCallId === "r1") await releaseRead.promise;
        if (event.toolCallId === "w") await releaseWrite.promise;
      },
    })) {  }
  })();
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  await settle();
  expect(order).toEqual(["r1"]);
  releaseRead.resolve();
  await settle();
  
  expect(order).toEqual(["r1", "w"]);
  releaseWrite.resolve();
  await consuming;
  expect(order).toEqual(["r1", "w", "r2"]);
});
