import { describe, expect, it } from "vitest";
import type { PermissionDecision } from "../../../../adapters/transport/agentRuntime";
import { resolveApprovalAsk } from "../approvalQuestion";

function decision(
  overrides: Partial<PermissionDecision> & {
    metadata?: Record<string, unknown>;
  } = {},
): PermissionDecision {
  return {
    id: "pd_1",
    sessionId: "ars_1",
    runId: null,
    stepId: null,
    toolCallId: null,
    coarseCategory: "high_risk",
    internalGate: "shell",
    action: "ask",
    reason: "Needs approval.",
    patterns: ["*"],
    userReply: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    resolvedAt: null,
    resumeToken: null,
    metadata: {},
    ...overrides,
  };
}

describe("resolveApprovalAsk", () => {
  it("shows the target host and operation for a delegated ACP approval", () => {
    expect(resolveApprovalAsk(decision({
      internalGate: "none",
      coarseCategory: "external_execution",
      metadata: { approvalSource: "delegated-acp", hostId: "node-B", delegatedOperation: "Update project files" },
    }))).toEqual({ kind: "tool", target: "node-B · Update project files" });
  });

  it("returns an empty target when a delegated ACP approval has no label", () => {
    expect(resolveApprovalAsk(decision({
      metadata: { approvalSource: "delegated-acp", hostId: " ", delegatedOperation: null },
    }))).toEqual({ kind: "tool", target: "" });
  });

  it("names the deleted file instead of describing a generic write", () => {
    expect(
      resolveApprovalAsk(
        decision({
          internalGate: "delete",
          coarseCategory: "write",
          patterns: ["src/old.ts"],
          metadata: { toolId: "file.delete", args: { path: "src/old.ts" } },
        }),
      ),
    ).toEqual({ kind: "delete", target: "src/old.ts" });
  });

  it("names the file in a sidecar approval with a provider-facing tool name", () => {
    expect(resolveApprovalAsk(decision({
      internalGate: "none",
      metadata: { engine: "rust", toolId: "file_delete", args: { path: "old.txt" } },
    }))).toEqual({ kind: "delete", target: "old.txt" });
  });

  it("separates reading an external file from changing one", () => {
    expect(
      resolveApprovalAsk(
        decision({
          internalGate: "external_path",
          coarseCategory: "read",
          metadata: { toolId: "file.read", args: { path: "/etc/hosts" } },
        }),
      ),
    ).toEqual({ kind: "read", target: "/etc/hosts" });

    expect(
      resolveApprovalAsk(
        decision({
          internalGate: "external_path",
          coarseCategory: "write",
          metadata: { toolId: "file.write", args: { path: "/tmp/out.txt" } },
        }),
      ),
    ).toEqual({ kind: "write", target: "/tmp/out.txt" });
  });

  it("uses the file_path of an edit as the subject", () => {
    expect(
      resolveApprovalAsk(
        decision({
          internalGate: "write",
          coarseCategory: "write",
          metadata: {
            toolId: "file.edit",
            args: { file_path: "src/a.ts", old_string: "a", new_string: "b" },
          },
        }),
      ),
    ).toEqual({ kind: "write", target: "src/a.ts" });
  });

  it("asks about the search query rather than the tool id", () => {
    expect(
      resolveApprovalAsk(
        decision({
          internalGate: "network",
          coarseCategory: "read",
          metadata: { toolId: "webSearch", args: { query: "Node 22 release notes" } },
        }),
      ),
    ).toEqual({ kind: "search", target: "Node 22 release notes" });
  });

  it("renders an argv command as the sentence subject", () => {
    expect(
      resolveApprovalAsk(
        decision({
          metadata: { toolId: "run", args: { argv: ["git", "push", "--force"] } },
        }),
      ),
    ).toEqual({ kind: "run", target: "git push --force" });
  });

  it("shows the full multiline bash command for external execution", () => {
    const command = `echo hello\necho ${"x".repeat(120)}`;
    const ask = resolveApprovalAsk(
      decision({ coarseCategory: "external_execution", metadata: { toolId: "bash", command } }),
    );
    expect(ask.kind).toBe("run");
    expect(ask.target).toBe(command);
  });
});
