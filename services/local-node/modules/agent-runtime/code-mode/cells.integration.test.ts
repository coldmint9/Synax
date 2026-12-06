import { afterEach, describe, expect, it } from "vitest";
import { executeCode } from "./executor.js";
import { CodeWorkerPool } from "./worker-pool.js";
import { CodeCellRegistry } from "./cells.js";
import { CODE_WORKER_CAPACITY } from "./contracts.js";







const pools: CodeWorkerPool[] = [];
function pool() {
  const created = new CodeWorkerPool();
  pools.push(created);
  return created;
}
afterEach(async () => {
  await Promise.all(pools.splice(0).map((created) => created.close()));
});


const sleep = (ms: number) => `await tools.call("sleep", { ms: ${ms} });`;

function run(
  workers: CodeWorkerPool,
  registry: CodeCellRegistry,
  code: string,
  timeoutMs: number,
  sessionId = "s1",
) {
  return executeCode(
    {
      code,
      limits: { timeoutMs },
      sessionId,
      toolCallId: "call-1",
      allowYield: true,
      callTool: async (_toolId, args) => {
        const { ms } = args as { ms: number };
        await new Promise((resolve) => setTimeout(resolve, ms));
        return {};
      },
    },
    workers,
    registry,
  );
}

describe("Code Mode cells", () => {
  it("keeps running programs from starving the next call", async () => {
    const registry = new CodeCellRegistry();
    const workers = pool();

    const first = await run(workers, registry, `${sleep(900)} return 1;`, 250);
    expect(first.status, first.error).toBe("yielded");
    expect(first.cellId).toBeTruthy();

    const second = await run(workers, registry, `${sleep(900)} return 2;`, 250);
    expect(second.status, second.error).toBe("yielded");
    expect(registry.snapshot().cells).toBe(2);

    
    const started = performance.now();
    const third = await run(workers, registry, `return 3;`, 5_000);
    expect(third.status).toBe("completed");
    expect(third.value).toBe(3);
    expect(performance.now() - started).toBeLessThan(CODE_WORKER_CAPACITY.waiting * 1000);

    const finished = await registry.wait("s1", first.cellId!, 5_000);
    expect(finished).toMatchObject({ status: "completed", value: 1 });
    await registry.wait("s1", second.cellId!, 5_000);
    expect(registry.snapshot().cells).toBe(0);
  }, 30_000);

  it("answers running when its own wait budget ends first", async () => {
    const registry = new CodeCellRegistry();
    const workers = pool();
    const yielded = await run(workers, registry, `${sleep(600)} return "late";`, 200);
    expect(yielded.status, yielded.error).toBe("yielded");

    const running = await registry.wait("s1", yielded.cellId!, 50);
    expect(running).toMatchObject({ state: "running", cellId: yielded.cellId });

    const finished = await registry.wait("s1", yielded.cellId!, 5_000);
    expect(finished).toMatchObject({ status: "completed", value: "late" });
  }, 30_000);

  it("cancels a cell when its session ends", async () => {
    const registry = new CodeCellRegistry();
    const workers = pool();
    const yielded = await run(workers, registry, `${sleep(4_000)} return 1;`, 200);
    expect(yielded.status, yielded.error).toBe("yielded");

    registry.disposeSession("s1");
    const finished = await registry.wait("s1", yielded.cellId!, 5_000);
    expect(finished).toMatchObject({ status: "cancelled" });
  }, 30_000);

  it("still fails at the deadline when the host does not allow yielding", async () => {
    const registry = new CodeCellRegistry();
    const workers = pool();
    const result = await executeCode(
      {
        code: `${sleep(800)} return 1;`,
        limits: { timeoutMs: 200 },
        sessionId: "s1",
        callTool: async (_toolId, args) => {
          const { ms } = args as { ms: number };
          await new Promise((resolve) => setTimeout(resolve, ms));
          return {};
        },
      },
      workers,
      registry,
    );
    expect(result.status, result.error).toBe("timed_out");
    expect(registry.snapshot().cells).toBe(0);
  }, 30_000);
});
