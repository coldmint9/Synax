import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: { activeRunId: null as string | null, mcpServerIds: ["mounted"] as string[],
    skillIds: [] as string[], sessionMetadata: {} as Record<string, unknown> },
  runs: new Map<string, { metadata: Record<string, unknown> }>(),
}));

vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    getSession: () => state.session,
    listRunToolCalls: () => [],
    getRun: (id: string) => state.runs.get(id)!,
  },
}));
vi.mock("../skill-context.js", () => ({ hasReusableLoadedSkill: () => false }));

import {
  activeTurnReferences,
  effectiveTurnMcpIds,
  pendingTurnReferenceSkillLoads,
  stageTurnReferences,
} from "../turn-reference-state.js";

const context = {
  references: [{ kind: "mcp" as const, id: "picked" }],
  content: "",
  skillIds: [],
  mcpServerIds: ["picked"],
};

describe("turn reference state", () => {
  beforeEach(() => {
    state.session = { activeRunId: null, mcpServerIds: ["mounted"], skillIds: [], sessionMetadata: {} };
    state.runs.clear();
  });

  it("skips retired built-in skill mounts when resuming a session", () => {
    state.session.skillIds = ["synax-builtin/local-mr-review", "synax-builtin/synax-design"];
    const calls = pendingTurnReferenceSkillLoads("s", { id: "run", metadata: {} });
    expect(calls).toEqual([]);
  });

  it("keeps the session mounts when no reference was selected", () => {
    expect(effectiveTurnMcpIds("s")).toEqual(["mounted"]);
  });


  it("uses the selected MCP server while the engine is still admitting the run", () => {
    const release = stageTurnReferences("s", context);
    expect(effectiveTurnMcpIds("s")).toEqual(["picked"]);
    release();
    expect(effectiveTurnMcpIds("s")).toEqual(["mounted"]);
  });

  it("reads the accepted input of the active run on later steps", () => {
    state.session.activeRunId = "run";
    state.runs.set("run", { metadata: { runtime: { input: { referenceContext: context } } } });
    expect(activeTurnReferences("s")).toBe(context);
    expect(effectiveTurnMcpIds("s")).toEqual(["picked"]);
  });

  it("prefers a promoted turnReferences document over the accepted input", () => {
    const promoted = { ...context, mcpServerIds: ["promoted"] };
    state.session.activeRunId = "run";
    state.runs.set("run", {
      metadata: { turnReferences: promoted, runtime: { input: { referenceContext: context } } },
    });
    expect(effectiveTurnMcpIds("s")).toEqual(["promoted"]);
  });

  it("does not let a stale release clear a newer staging", () => {
    const releaseOld = stageTurnReferences("s", context);
    const releaseNew = stageTurnReferences("s", { ...context, mcpServerIds: ["newer"] });
    releaseOld();
    expect(effectiveTurnMcpIds("s")).toEqual(["newer"]);
    releaseNew();
  });

});
