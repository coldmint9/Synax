import { describe, expect, it } from "vitest";
import {
  allocateSuperRunId,
  createEmptySuperGraph,
  findSuperRunByChild,
  focusSuperRun,
  isSuperRunOpen,
  removeSuperRun,
  superRunProgress,
  upsertSuperRun,
  workspaceFromMetadata,
  workspaceHasPlannedNodes,
  type SuperGraph,
  type SuperNode,
  type SuperWorkspace,
} from "../../../../../packages/contracts/super-coding.js";

const NOW = "2026-10-29T00:00:00.000Z";
const LATER = "2026-10-29T00:01:00.000Z";

function node(id: string, overrides: Partial<SuperNode> = {}): SuperNode {
  return {
    id,
    title: id,
    taskType: "implement",
    objective: id,
    deliverable: id,
    acceptance: [],
    scope: [],
    status: "queued",
    depth: 0,
    model: "model",
    effort: "high",
    childSessionId: null,
    messages: 0,
    summary: null,
    error: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function run(id: string, overrides: Partial<SuperGraph> = {}): SuperGraph {
  return {
    ...createEmptySuperGraph({ sessionId: "session-1", now: NOW, id }),
    ...overrides,
  };
}

function workspace(runs: SuperGraph[]): SuperWorkspace {
  return {
    sessionId: "session-1",
    rev: runs.length,
    runs,
    updatedAt: NOW,
  };
}

describe("allocateSuperRunId", () => {
  it("keeps the first run on the legacy id", () => {
    expect(allocateSuperRunId("session-1", [])).toBe("super:session-1");
  });

  it("numbers later runs after the legacy id is taken", () => {
    expect(allocateSuperRunId("session-1", ["super:session-1"])).toBe(
      "super:session-1:2",
    );
    expect(
      allocateSuperRunId("session-1", ["super:session-1", "super:session-1:2"]),
    ).toBe("super:session-1:3");
  });
});

describe("workspaceFromMetadata", () => {
  it("promotes a legacy superGraph into a single-run workspace", () => {
    const graph = run("super:session-1", { rev: 4, updatedAt: LATER });
    expect(
      workspaceFromMetadata("session-1", { superGraph: graph }, NOW),
    ).toEqual({
      sessionId: "session-1",
      rev: 4,
      runs: [graph],
      updatedAt: LATER,
    });
  });

  it("prefers the persisted workspace over the legacy alias", () => {
    const first = run("super:session-1");
    const second = run("super:session-1:2", { title: "Review" });
    const stored = workspace([first, second]);
    stored.rev = 9;
    expect(
      workspaceFromMetadata(
        "session-1",
        { superWorkspace: stored, superGraph: first },
        NOW,
      ),
    ).toEqual(stored);
  });

  it("returns an empty workspace when neither field is set", () => {
    expect(workspaceFromMetadata("session-1", {}, NOW)).toEqual({
      sessionId: "session-1",
      rev: 0,
      runs: [],
      updatedAt: NOW,
    });
  });
});

describe("focusSuperRun", () => {
  it("returns a named run even when it is no longer open", () => {
    const done = run("super:session-1", { phase: "done", updatedAt: LATER });
    const open = run("super:session-1:2", { phase: "running", updatedAt: NOW });
    expect(focusSuperRun(workspace([done, open]), done.id)?.id).toBe(done.id);
  });

  it("prefers the most recently updated open run", () => {
    const older = run("super:session-1", { phase: "running", updatedAt: NOW });
    const newer = run("super:session-1:2", {
      phase: "planning",
      updatedAt: LATER,
    });
    const done = run("super:session-1:3", { phase: "done", updatedAt: "2026-10-29T00:02:00.000Z" });
    expect(focusSuperRun(workspace([older, newer, done]))?.id).toBe(newer.id);
  });
});

describe("isSuperRunOpen", () => {
  it("treats only planning and running as open", () => {
    expect(isSuperRunOpen("planning")).toBe(true);
    expect(isSuperRunOpen("running")).toBe(true);
    expect(isSuperRunOpen("done")).toBe(false);
    expect(isSuperRunOpen("stopped")).toBe(false);
    expect(isSuperRunOpen("failed")).toBe(false);
  });
});

describe("upsert and remove", () => {
  it("inserts a new run and replaces an existing one by id", () => {
    const first = run("super:session-1");
    let next = upsertSuperRun(workspace([]), first, LATER);
    expect(next.runs).toEqual([first]);
    expect(next.rev).toBe(1);
    const updated = { ...first, title: "Auth", rev: 2 };
    next = upsertSuperRun(next, updated, LATER);
    expect(next.runs).toEqual([updated]);
    expect(next.rev).toBe(2);
  });

  it("removes one run without touching the others", () => {
    const first = run("super:session-1");
    const second = run("super:session-1:2");
    const next = removeSuperRun(workspace([first, second]), first.id, LATER);
    expect(next.runs).toEqual([second]);
  });
});

describe("findSuperRunByChild", () => {
  it("finds the run that owns a child session", () => {
    const first = run("super:session-1", {
      nodes: [node("a", { childSessionId: "child-a" })],
    });
    const second = run("super:session-1:2", {
      nodes: [node("b", { childSessionId: "child-b" })],
    });
    expect(findSuperRunByChild(workspace([first, second]), "child-b")?.id).toBe(
      second.id,
    );
    expect(findSuperRunByChild(workspace([first, second]), "child-z")).toBeNull();
  });
});

describe("superRunProgress", () => {
  it("counts visible running, waiting, and finished nodes", () => {
    const graph = run("super:session-1", {
      nodes: [
        node("a", { status: "running" }),
        node("b", { status: "waiting_input" }),
        node("c", { status: "completed" }),
        node("d", { status: "failed" }),
        node("e", { status: "archived" }),
        node("f", { status: "queued" }),
      ],
    });
    expect(superRunProgress(graph)).toEqual({
      running: 2,
      done: 2,
      total: 5,
    });
  });
});

describe("workspaceHasPlannedNodes", () => {
  it("is true when any run already has nodes", () => {
    expect(workspaceHasPlannedNodes({ superGraph: run("super:session-1") })).toBe(
      false,
    );
    expect(
      workspaceHasPlannedNodes({
        superWorkspace: workspace([
          run("super:session-1"),
          run("super:session-1:2", { nodes: [node("a")] }),
        ]),
      }),
    ).toBe(true);
  });
});
