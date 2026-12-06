import type {
  AgentContextBlock,
  AgentContextBundle,
  BuildContextRequest,
} from "./contracts.js";
import { makeRuntimeId, nowIso } from "./runtime-ids.js";
import { agentRuntimeStore, type AgentRuntimeStore } from "./session-store.js";

export class AgentContextBuilder {
  constructor(private readonly store: AgentRuntimeStore = agentRuntimeStore) {}

  build(
    projectId: string,
    input: BuildContextRequest & { sessionId?: string } = {},
  ): AgentContextBundle {
    const include = input.include ?? ["coord", "memory", "graph", "review"];
    const warnings: string[] = [];
    const blocks: AgentContextBlock[] = [];

    for (const kind of include) {
      const normalizedKind =
        kind === "coord"
          ? ("goal" as const)
          : kind === "graph"
            ? ("code" as const)
            : kind;
      blocks.push({
        id: makeRuntimeId("acblk"),
        kind: normalizedKind,
        title: `${kind} context`,
        content: this.describeContext(projectId, kind, input.nodeId ?? null),
        sourceType: kind,
        sourceId: input.nodeId ?? projectId,
      });
    }

    if (!input.nodeId)
      warnings.push(
        "No CoordForest node id supplied; bundle is project-level.",
      );

    const bundle: AgentContextBundle = {
      id: makeRuntimeId("acb"),
      projectId,
      sessionId: input.sessionId ?? null,
      nodeId: input.nodeId ?? null,
      profileId: input.profileId ?? null,
      blocks,
      citations: input.nodeId
        ? [{ id: makeRuntimeId("cite"), nodeId: input.nodeId }]
        : [],
      warnings,
      createdAt: nowIso(),
    };
    const saved = this.store.saveContextBundle(bundle);
    if (bundle.sessionId) {
      void import("./sidecar/runtime-history.js")
        .then(({ runtimeHistory }) => runtimeHistory.persistHistoryObject(bundle.sessionId!, "runtime.context", saved))
        .catch(() => {});
    }
    return saved;
  }

  private describeContext(
    projectId: string,
    kind: NonNullable<BuildContextRequest["include"]>[number],
    nodeId: string | null,
  ): string {
    if (kind === "coord")
      return nodeId
        ? `CoordForest node ${nodeId} in project ${projectId}.`
        : `Project ${projectId} coordination context.`;
    if (kind === "graph")
      return "Read project files and search source code for relevant context.";
    if (kind === "review")
      return "Review evidence hook prepared for completed action and goal review results.";
    return "Additional context hook prepared.";
  }
}

export const agentContextBuilder = new AgentContextBuilder();
