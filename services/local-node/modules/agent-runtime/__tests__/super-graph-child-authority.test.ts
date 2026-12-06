






import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { toolRegistry } from "../tool-registry.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { controlToolError } from "../control-policy.js";
import { buildNativeStepContext } from "../native-step-context.js";
import type { AgentSession } from "../contracts.js";
import type {
  SuperGraph,
  SuperNodeStatus,
  SuperPhase,
} from "../../../../../packages/contracts/super-coding.js";

const SUSPENDED =
  "The controlling session is not running; execution is suspended.";
const projectId = "project-alpha";
const workspaceRoot = fs.realpathSync(process.cwd());

function graphNode(childSessionId: string | null, status: SuperNodeStatus) {
  return {
    id: "p0-package",
    title: "P0 package",
    taskType: "implement" as const,
    objective: "Build the package skeleton.",
    deliverable: "packages/memory",
    acceptance: ["boundaries.test.ts passes"],
    scope: ["packages/memory"],
    status,
    depth: 0,
    model: "",
    effort: "high" as const,
    childSessionId,
    messages: 0,
    summary: null,
    error: null,
    createdAt: "2026-11-02T04:01:54.866Z",
    updatedAt: "2026-11-02T04:01:54.866Z",
  };
}

function graphFor(
  parentSessionId: string,
  phase: SuperPhase,
  node: ReturnType<typeof graphNode>,
): SuperGraph {
  return {
    id: `super:${parentSessionId}`,
    sessionId: parentSessionId,
    rev: 2,
    phase,
    maxNodes: 8,
    maxConcurrent: 5,
    nodes: [node],
    edges: [],
    verifyNodeId: null,
    createdAt: "2026-11-02T04:01:54.866Z",
    updatedAt: "2026-11-02T04:01:54.866Z",
  };
}


function superTree() {
  const parent = agentSessionRuntime.create({
    projectId,
    profileId: "synax",
    prompt: "Plan the memory package graph.",
    workDir: workspaceRoot,
    permissionTier: "unrestricted",
    sessionMetadata: { mode: "super" },
  });
  const child = (name: string) =>
    agentSessionRuntime.create({
      projectId,
      profileId: "subagent",
      parentSessionId: parent.id,
      prompt: name,
      workDir: workspaceRoot,
      permissionTier: "unrestricted",
      sessionMetadata: {
        mode: "super",
        subagentName: name,
        subagentProfile: {
          version: 1,
          parentSessionId: parent.id,
          workspaceRoot,
          profile: {
            name,
            description: "Graph node",
            instructions: "Complete the delegated task.",
            access: "inherit",
          },
          capabilities: ["file.read", "file.write", "rg"],
        },
      },
    });
  const node = child("P0 package");
  const unrelated = child("not a graph node");
  return { parent, node, unrelated };
}

function childSession(id: string): AgentSession {
  return store.getSession(id);
}

function mountedToolIds(sessionId: string): string[] {
  return toolRegistry.listForSession(sessionId).map((tool) => tool.id);
}

describe("super graph child execution authority", () => {
  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
    ensureSynaxAgentRegistered();
  });

  it("keeps a running node's tools after the parent's planning turn ends", async () => {
    const { parent, node } = superTree();
    
    store.updateSession(parent.id, { status: "completed" });
    store.updateSessionMetadata(parent.id, {
      superGraph: graphFor(parent.id, "running", graphNode(node.id, "running")),
    });

    expect(controlToolError(childSession(node.id), { id: "file.read" })).toBeNull();
    expect(mountedToolIds(node.id)).toEqual(
      expect.arrayContaining(["file.read", "file.write", "rg"]),
    );
    
    const context = await buildNativeStepContext(
      node.id,
      { model: "deepseek-flash" } as Parameters<typeof buildNativeStepContext>[1],
      "continue the node",
      1,
    );
    expect(context.tools.map((tool) => tool.runtimeName)).toEqual(
      expect.arrayContaining(["file.read", "file.write", "rg"]),
    );
  });

  it("keeps waiting nodes authorized so a paused node can resume", () => {
    const { parent, node } = superTree();
    store.updateSession(parent.id, { status: "completed" });
    store.updateSessionMetadata(parent.id, {
      superGraph: graphFor(
        parent.id,
        "running",
        graphNode(node.id, "waiting_permission"),
      ),
    });

    expect(controlToolError(childSession(node.id), { id: "file.read" })).toBeNull();
  });

  it("still suspends a child the graph no longer owns", () => {
    const { parent, unrelated } = superTree();
    store.updateSession(parent.id, { status: "completed" });
    store.updateSessionMetadata(parent.id, {
      superGraph: graphFor(parent.id, "running", graphNode("some-other-child", "running")),
    });

    expect(controlToolError(childSession(unrelated.id), { id: "file.read" })).toBe(
      SUSPENDED,
    );
    expect(mountedToolIds(unrelated.id)).toEqual([]);
  });

  for (const [phase, nodeStatus] of [
    ["failed", "failed"],
    ["stopped", "running"],
    ["done", "running"],
    ["running", "completed"],
  ] as const) {
    it(`suspends the child when the graph is ${phase} with a ${nodeStatus} node`, () => {
      const { parent, node } = superTree();
      store.updateSession(parent.id, { status: "completed" });
      store.updateSessionMetadata(parent.id, {
        superGraph: graphFor(
          parent.id,
          phase,
          graphNode(node.id, nodeStatus as SuperNodeStatus),
        ),
      });

      expect(controlToolError(childSession(node.id), { id: "file.read" })).toBe(
        SUSPENDED,
      );
      expect(mountedToolIds(node.id)).toEqual([]);
    });
  }

  it("suspends the child when the user stopped the primary session", () => {
    const { parent, node } = superTree();
    store.updateSession(parent.id, { status: "interrupted" });
    store.updateSessionMetadata(parent.id, {
      manualStop: { at: "2026-11-02T04:02:09.000Z", reason: "Stopped by user." },
      superGraph: graphFor(parent.id, "running", graphNode(node.id, "running")),
    });

    expect(controlToolError(childSession(node.id), { id: "file.read" })).toBe(
      SUSPENDED,
    );
    expect(mountedToolIds(node.id)).toEqual([]);
  });

  it("owns its node after a stop superseded by the parent's planning run", () => {
    const { parent, node } = superTree();
    
    
    
    store.updateSessionMetadata(parent.id, {
      manualStop: { at: "2026-11-23T01:21:29.714Z", reason: "User requested session stop." },
    });
    store.appendRun({
      id: "run-planning",
      sessionId: parent.id,
      status: "completed",
      startedAt: "2026-11-23T01:21:33.604Z",
      completedAt: "2026-11-23T01:24:07.024Z",
      triggerMessageId: null,
      currentStep: 1,
      model: null,
      stopReason: null,
      metadata: {},
    });
    store.updateSession(parent.id, { status: "completed", activeRunId: null });
    store.updateSessionMetadata(parent.id, {
      superGraph: graphFor(parent.id, "running", graphNode(node.id, "running")),
    });

    expect(controlToolError(childSession(node.id), { id: "file.read" })).toBeNull();
    expect(mountedToolIds(node.id)).toEqual(
      expect.arrayContaining(["file.read", "file.write", "rg"]),
    );
  });

  it("refuses the model request instead of sending an empty tool set", async () => {
    const { parent, node } = superTree();
    store.updateSession(parent.id, { status: "completed" });
    store.updateSessionMetadata(parent.id, {
      superGraph: graphFor(parent.id, "done", graphNode(node.id, "completed")),
    });
    
    expect(mountedToolIds(node.id)).toEqual([]);

    await expect(
      buildNativeStepContext(
        node.id,
        { model: "deepseek-flash" } as Parameters<typeof buildNativeStepContext>[1],
        "continue the node",
        1,
      ),
    ).rejects.toThrow(/no usable tool.*execution is suspended/s);
  });
});
