import { describe, expect, it } from "vitest";
import type { SuperGraph } from "../../../../../packages/contracts/super-coding";
import type {
  SessionBackgroundProcess,
  SessionEnvironmentSubagent,
} from "../../../adapters/transport/agentRuntime";
import { backgroundTaskRows } from "../backgroundTasksModel";

function processItem(
  id: string,
  overrides: Partial<SessionBackgroundProcess> = {},
): SessionBackgroundProcess {
  return {
    id,
    command: "npm run dev",
    pid: 42,
    state: "active",
    exitCode: null,
    startedAt: "2026-11-20T10:00:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

function runItem(
  id: string,
  overrides: Partial<SuperGraph> = {},
): SuperGraph {
  return {
    id,
    sessionId: "s",
    title: `Run ${id}`,
    rev: 1,
    phase: "running",
    maxNodes: 2,
    maxConcurrent: 1,
    nodes: [],
    edges: [],
    verifyNodeId: null,
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:05:00.000Z",
    ...overrides,
  } as SuperGraph;
}

function childItem(
  id: string,
  overrides: Partial<SessionEnvironmentSubagent> = {},
): SessionEnvironmentSubagent {
  return {
    id,
    parentSessionId: "s",
    profileId: "explorer",
    status: "running",
    title: null,
    prompt: `Task ${id}`,
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:05:00.000Z",
    completedAt: null,
    resultSummary: null,
    ...overrides,
  };
}

describe("backgroundTaskRows", () => {
  it("names each row with its task title, never the raw command", () => {
    const { live } = backgroundTaskRows({
      processes: [
        processItem("cmd", {
          taskTitle: "Dev server",
          command: "cd /work && npm run dev",
        }),
      ],
      runs: [runItem("run")],
      subagents: [childItem("child")],
      locale: "en",
    });
    expect(live.map((row) => [row.kind, row.title])).toEqual([
      ["command", "Dev server"],
      ["run", "Run run"],
      ["task", "Task child"],
    ]);
  });

  it("falls back to the command when the runtime did not name the task", () => {
    const { live } = backgroundTaskRows({
      processes: [processItem("cmd")],
      runs: [],
      subagents: [],
      locale: "en",
    });
    expect(live[0]).toMatchObject({ kind: "command", title: "npm run dev" });
  });

  it("keeps live work oldest first and settled work newest first", () => {
    const { live, finished } = backgroundTaskRows({
      processes: [
        processItem("newer", {
          startedAt: "2026-11-20T10:10:00.000Z",
        }),
        processItem("older", {
          startedAt: "2026-11-20T10:00:00.000Z",
        }),
        processItem("done-old", {
          state: "closed",
          exitCode: 0,
          endedAt: "2026-11-20T10:01:00.000Z",
        }),
        processItem("done-new", {
          state: "closed",
          exitCode: 0,
          endedAt: "2026-11-20T10:02:00.000Z",
        }),
      ],
      runs: [],
      subagents: [],
      locale: "en",
    });
    expect(live.map((row) => row.id)).toEqual(["older", "newer"]);
    expect(finished.map((row) => row.id)).toEqual(["done-new", "done-old"]);
  });

  it("treats a finished phase as settled but a run with live nodes as live", () => {
    const { live, finished } = backgroundTaskRows({
      processes: [],
      runs: [
        runItem("settled", { phase: "done" }),
        runItem("winding-down", {
          phase: "failed",
          nodes: [
            {
              id: "n1",
              title: "Cleanup",
              status: "running",
            } as SuperGraph["nodes"][number],
          ],
        }),
      ],
      subagents: [],
      locale: "en",
    });
    expect(live.map((row) => row.id)).toEqual(["winding-down"]);
    expect(finished.map((row) => row.id)).toEqual(["settled"]);
  });

  it("counts a delegated child until it reaches a terminal status", () => {
    const { live, finished } = backgroundTaskRows({
      processes: [],
      runs: [],
      subagents: [
        childItem("waiting", { status: "waiting_input" }),
        childItem("done", {
          status: "completed",
          completedAt: "2026-11-20T10:09:00.000Z",
        }),
        childItem("cancelled", {
          status: "cancelled",
          completedAt: "2026-11-20T10:08:00.000Z",
        }),
      ],
      locale: "zh",
    });
    expect(live.map((row) => row.id)).toEqual(["waiting"]);
    expect(finished.map((row) => row.id)).toEqual(["done", "cancelled"]);
  });

  it("counts a workflow without counting its current or previous executors", () => {
    const { live, finished } = backgroundTaskRows({
      processes: [],
      runs: [
        runItem("workflow", {
          nodes: [
            { id: "verify", status: "completed", childSessionId: "linked" } as SuperGraph["nodes"][number],
          ],
        }),
      ],
      subagents: [
        childItem("linked", { title: "不同的执行会话标题", status: "completed" }),
        childItem("previous-attempt", { workflowExecutor: true, status: "failed" }),
        childItem("starting", { workflowExecutor: true, status: "queued" }),
        childItem("standalone", { title: "不同的执行会话标题", status: "completed" }),
      ],
      locale: "zh",
    });
    expect(live.map((row) => row.id)).toEqual(["workflow"]);
    expect(finished).toEqual([
      expect.objectContaining({
        kind: "task",
        executorSessionId: "standalone",
        status: "completed",
      }),
    ]);
  });
});
