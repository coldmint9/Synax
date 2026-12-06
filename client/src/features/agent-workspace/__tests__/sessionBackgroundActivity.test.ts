import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import type { AgentSessionStatus } from "../../../adapters/transport/agentRuntime";
import type {
  SuperGraph,
  SuperNode,
} from "../../../../../packages/contracts/super-coding";
import {
  sessionAutoWakeable,
  sessionBackgroundAlive,
  sessionBackgroundOnly,
  sessionRunOrigin,
} from "../sessionBackgroundActivity";

const AT = "2026-11-19T00:00:00.000Z";

function node(status: SuperNode["status"], id = "n1"): SuperNode {
  return {
    id,
    title: id,
    taskType: "implement",
    objective: "",
    deliverable: "",
    acceptance: [],
    scope: [],
    status,
    depth: 0,
    model: "",
    effort: "high",
    childSessionId: null,
    messages: 0,
    summary: null,
    error: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

function graph(
  overrides: Partial<SuperGraph> = {},
  nodes: SuperNode[] = [node("running")],
): SuperGraph {
  return {
    id: "super:s1",
    sessionId: "s1",
    rev: 1,
    phase: "running",
    maxNodes: 8,
    maxConcurrent: 5,
    nodes,
    edges: [],
    verifyNodeId: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}


const LIVE_WORKSPACE = {
  superWorkspace: { sessionId: "s1", rev: 1, runs: [graph()], updatedAt: AT },
};


const LEGACY_GRAPH = { superGraph: graph() };

function workspace(runs: SuperGraph[]) {
  return { superWorkspace: { sessionId: "s1", rev: runs.length, runs, updatedAt: AT } };
}

interface Fixture {
  id: string;
  updatedAt: string;
  status: AgentSessionStatus;
  sessionMetadata: Record<string, unknown> | null;
}

function session(overrides: Partial<Fixture> = {}): Fixture {
  return {
    id: "s1",
    updatedAt: AT,
    status: "running",
    sessionMetadata: null,
    ...overrides,
  };
}

describe("sessionRunOrigin", () => {
  it("trusts an explicit user marker only", () => {
    expect(sessionRunOrigin(session({ sessionMetadata: { runOrigin: "user" } }))).toBe("user");
    expect(sessionRunOrigin(session({ sessionMetadata: { runOrigin: "agent" } }))).toBe("agent");
    
    expect(sessionRunOrigin(session({ sessionMetadata: {} }))).toBe("agent");
    expect(sessionRunOrigin(session({ sessionMetadata: null }))).toBe("agent");
  });
});

describe("sessionBackgroundAlive", () => {
  it("reads a live run out of the persisted workspace", () => {
    expect(sessionBackgroundAlive(session({ sessionMetadata: LIVE_WORKSPACE }))).toBe(true);
  });

  it("counts a background task the runtime still runs", () => {
    expect(sessionBackgroundAlive(session(), 0, true)).toBe(true);
    expect(sessionBackgroundAlive(session(), 0, false)).toBe(false);
  });

  it("accepts the legacy single-graph metadata", () => {
    expect(sessionBackgroundAlive(session({ sessionMetadata: LEGACY_GRAPH }))).toBe(true);
  });

  it("treats a settled run as finished", () => {
    for (const phase of ["stopped", "done", "failed"] as const) {
      const settled = workspace([graph({ phase }, [node("completed")])]);
      expect(sessionBackgroundAlive(session({ sessionMetadata: settled }))).toBe(false);
    }
  });

  it("keeps a winding-down run alive while a child still works", () => {
    const runs = [graph({ phase: "stopped" }, [node("paused")])];
    expect(sessionBackgroundAlive(session({ sessionMetadata: workspace(runs) }))).toBe(true);
  });

  it("counts any live run among several, and delegated subagents", () => {
    const runs = [graph({ id: "a", phase: "done" }, [node("completed")]), graph({ id: "b" })];
    expect(sessionBackgroundAlive(session({ sessionMetadata: workspace(runs) }))).toBe(true);
    expect(sessionBackgroundAlive(session(), 2)).toBe(true);
    expect(sessionBackgroundAlive(session(), 0)).toBe(false);
  });

  it("reports nothing for a session with no background work", () => {
    expect(sessionBackgroundAlive(session())).toBe(false);
    expect(sessionBackgroundAlive(session({ sessionMetadata: {} }))).toBe(false);
  });
});

describe("sessionBackgroundOnly", () => {
  it("replaces the settled dot once the hand-off continues", () => {
    expect(
      sessionBackgroundOnly(session({ sessionMetadata: LIVE_WORKSPACE, status: "completed" })),
    ).toBe(true);
    
    expect(
      sessionBackgroundOnly(
        session({
          sessionMetadata: { ...LIVE_WORKSPACE, runOrigin: "user" },
          status: "completed",
        }),
      ),
    ).toBe(true);
  });

  it("keeps the run dot for the round the user started", () => {
    expect(
      sessionBackgroundOnly(
        session({
          sessionMetadata: { ...LIVE_WORKSPACE, runOrigin: "user" },
          status: "running",
        }),
      ),
    ).toBe(false);
  });

  it("hands a run the agent drives over to the background dot", () => {
    expect(
      sessionBackgroundOnly(
        session({
          sessionMetadata: { ...LIVE_WORKSPACE, runOrigin: "agent" },
          status: "running",
        }),
      ),
    ).toBe(true);
    
    expect(
      sessionBackgroundOnly(session({ sessionMetadata: LIVE_WORKSPACE, status: "running" })),
    ).toBe(true);
    for (const status of ["queued", "stopping"] as const) {
      expect(sessionBackgroundOnly(session({ sessionMetadata: LIVE_WORKSPACE, status }))).toBe(
        true,
      );
      expect(
        sessionBackgroundOnly(
          session({ sessionMetadata: { ...LIVE_WORKSPACE, runOrigin: "user" }, status }),
        ),
      ).toBe(false);
    }
  });

  it("lets a state that asks for the user win over background work", () => {
    for (const status of [
      "waiting_input",
      "waiting_permission",
      "paused",
      "interrupted",
      "failed",
      "cancelled",
    ] as const) {
      expect(sessionBackgroundOnly(session({ sessionMetadata: LIVE_WORKSPACE, status }))).toBe(
        false,
      );
    }
  });

  it("keeps the compaction dot the user started", () => {
    expect(
      sessionBackgroundOnly(session({ sessionMetadata: LIVE_WORKSPACE, status: "completed" }), {
        compacting: true,
      }),
    ).toBe(false);
  });

  it("stays false while no background work is alive", () => {
    expect(sessionBackgroundOnly(session({ status: "running" }))).toBe(false);
    expect(
      sessionBackgroundOnly(
        session({ sessionMetadata: { runOrigin: "agent" }, status: "running" }),
      ),
    ).toBe(false);
    expect(
      sessionBackgroundOnly(
        session({
          sessionMetadata: workspace([graph({ phase: "done" }, [node("completed")])]),
          status: "completed",
        }),
      ),
    ).toBe(false);
  });

  it("counts delegated subagents as the background work", () => {
    expect(sessionBackgroundOnly(session({ status: "completed" }), { liveSubagents: 1 })).toBe(
      true,
    );
    expect(sessionBackgroundOnly(session({ status: "failed" }), { liveSubagents: 1 })).toBe(false);
  });

  it("breathes on a settled row the index reports a live Super run for", () => {
    
    
    expect(
      sessionBackgroundOnly(session({ status: "completed" }), { liveSuperRun: true }),
    ).toBe(true);
    expect(
      sessionBackgroundOnly(session({ status: "completed" }), { liveSuperRun: false }),
    ).toBe(false);
    
    expect(
      sessionAutoWakeable(session({ status: "completed" }), { liveSuperRun: true }),
    ).toBe(false);
  });

  it("breathes on a settled row that still runs a background task", () => {
    expect(
      sessionBackgroundOnly(session({ status: "completed" }), { liveBackgroundTasks: true }),
    ).toBe(true);
    expect(
      sessionBackgroundOnly(session({ status: "completed" }), { liveBackgroundTasks: false }),
    ).toBe(false);
  });

  it("keeps the user's own run dot while a task runs beside it", () => {
    expect(
      sessionBackgroundOnly(
        session({ sessionMetadata: { runOrigin: "user" }, status: "running" }),
        { liveBackgroundTasks: true },
      ),
    ).toBe(false);
  });

  it("lets a state that asks for the user outrank a background task", () => {
    for (const status of [
      "waiting_input",
      "waiting_permission",
      "paused",
      "interrupted",
      "failed",
    ] as const) {
      expect(
        sessionBackgroundOnly(session({ status }), { liveBackgroundTasks: true }),
      ).toBe(false);
    }
  });
});

describe("sessionAutoWakeable", () => {
  it("is true only for a completed session that still has a background task", () => {
    expect(sessionAutoWakeable(session({ status: "completed" }), { liveBackgroundTasks: true })).toBe(true);
    expect(sessionAutoWakeable(session({ status: "completed" }), { liveBackgroundTasks: false })).toBe(false);
    expect(sessionAutoWakeable(session({ status: "completed" }))).toBe(false);
  });

  it("stays off while the conversation itself is still in flight", () => {
    for (const status of ["running", "queued", "stopping", "waiting_input", "failed"] as const) {
      expect(
        sessionAutoWakeable(session({ status }), { liveBackgroundTasks: true }),
      ).toBe(false);
    }
  });

  it("does not claim auto-wake during a compaction the user started", () => {
    expect(
      sessionAutoWakeable(session({ status: "completed" }), {
        liveBackgroundTasks: true,
        compacting: true,
      }),
    ).toBe(false);
  });
});

const indexCss = readFileSync(resolve(import.meta.dirname, "../../../index.css"), "utf8");




function topLevelDeclarations(css: string, selector: string) {
  const result: Record<string, string> = {};
  postcss.parse(css).walkRules((rule) => {
    if (rule.parent?.type !== "root" || !rule.selectors.includes(selector)) return;
    rule.walkDecls((decl) => { result[decl.prop] = decl.value; });
  });
  return result;
}

function mediaDeclarations(css: string, params: string, selector: string) {
  const result: Record<string, string> = {};
  postcss.parse(css).walkAtRules("media", (atRule) => {
    if (atRule.params !== params) return;
    atRule.walkRules((rule) => {
      if (!rule.selectors.includes(selector)) return;
      rule.walkDecls((decl) => { result[decl.prop] = decl.value; });
    });
  });
  return result;
}

const BACKGROUND_DOT = ".session-list-dot--background";
const BREATHE = "session-list-dot-breathe";

describe("session background dot styles", () => {
  it("inks the dot in muted foreground and hands it to the breathe animation", () => {
    const dot = topLevelDeclarations(indexCss, BACKGROUND_DOT);
    expect(dot.background).toContain("var(--muted-foreground)");
    expect(dot.animation).toContain(BREATHE);
  });

  it("breathes on opacity alone so no row box is laid out or repainted", () => {
    const props: string[] = [];
    let keyframes = 0;
    postcss.parse(indexCss).walkAtRules("keyframes", (atRule) => {
      if (atRule.params !== BREATHE) return;
      keyframes += 1;
      atRule.walkDecls((decl) => { props.push(decl.prop); });
    });
    expect(keyframes).toBe(1);
    expect(props.length).toBeGreaterThan(0);
    expect([...new Set(props)]).toEqual(["opacity"]);
    for (const layout of ["width", "height", "margin", "transform", "background-position"]) {
      expect(props).not.toContain(layout);
    }
  });

  it("rests the dot but keeps it visible when motion is reduced", () => {
    const reduced = mediaDeclarations(indexCss, "(prefers-reduced-motion: reduce)", BACKGROUND_DOT);
    expect(reduced.animation).toBe("none");
    expect(reduced.opacity).toBeDefined();
  });

  it("keeps the system text ink and no motion when colours are forced", () => {
    const forced = mediaDeclarations(indexCss, "(forced-colors: active)", BACKGROUND_DOT);
    expect(forced.background).toContain("CanvasText");
    expect(forced.animation).toBe("none");
  });
});
