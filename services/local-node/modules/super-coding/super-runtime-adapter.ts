







import { setTimeout as waitForRetry } from "node:timers/promises";
import { createHash } from "node:crypto";
import {
  SUPER_CONTINUATION_PREFIX,
  SUPER_DEFAULT_CONFIG,
  findSuperRunByChild,
  focusSuperRun,
  isSuperNodeWaiting,
  removeSuperRun,
  resolveSuperModel,
  upsertSuperRun,
  workspaceFromMetadata,
  type SuperCodingConfig,
  type SuperGraph,
  type SuperTaskType,
  type SuperWorkspace,
} from "../../../../packages/contracts/super-coding.js";
import type {
  RuntimeEventType,
  ToolExecutionInput,
} from "../agent-runtime/contracts.js";
import { interruptAgentSessionsAndWait } from "../agent-runtime/agent-stream-proxy.js";
import { agentEventService } from "../agent-runtime/event-service.js";
import { inputQueueRuntime } from "../agent-runtime/input-queue-runtime.js";
import { runCoordinator } from "../agent-runtime/run-coordinator.js";
import { nowIso } from "../agent-runtime/runtime-ids.js";
import { emitRuntimeBusEvent } from "../agent-runtime/runtime-bus-bridge.js";
import { agentRuntimeStore } from "../agent-runtime/session-store.js";
import { agentSessionRuntime } from "../agent-runtime/session-runtime.js";
import { runtimeSessionControl } from "../agent-runtime/sidecar/runtime-session-control.js";
import { subagentProfileSchema } from "../agent-runtime/subagent-config.js";
import { createConfiguredSubagent } from "../agent-runtime/subagent-delegation.js";
import {
  getSubagentLiveness,
  readPersistedSubagentResult,
  runChildToCompletion,
  type SubagentTaskMetadata,
} from "../agent-runtime/subagent-orchestrator.js";
import {
  getGlobalConfigForRuntime,
} from "../../infrastructure/runtime/config/config-store.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import { awaitingParentClose, SuperGraphConflictError, type SuperServiceDeps } from "./super-service.js";

export { SuperGraphConflictError } from "./super-service.js";

export interface SuperRuntimeAdapterOptions {
  




  onChildSettled?: (input: {
    parentSessionId: string;
    childSessionId: string;
    status: string;
    summary?: string | null;
  }) => Promise<void> | void;
}

function storedWorkspace(sessionId: string): SuperWorkspace {
  const session = agentRuntimeStore.tryGetSession(sessionId);
  return workspaceFromMetadata(
    sessionId,
    session?.sessionMetadata ?? {},
    nowIso(),
  );
}

function storedGraphs(sessionId: string): SuperGraph[] {
  return storedWorkspace(sessionId).runs.map((run) => structuredClone(run));
}

function storedGraph(sessionId: string, runId?: string): SuperGraph | null {
  const graph = focusSuperRun(storedWorkspace(sessionId), runId);
  return graph ? structuredClone(graph) : null;
}

function persistWorkspace(sessionId: string, workspace: SuperWorkspace): void {
  const focus = focusSuperRun(workspace);
  agentRuntimeStore.updateSessionMetadata(sessionId, {
    superWorkspace: workspace.runs.length ? structuredClone(workspace) : null,
    superGraph: focus ? structuredClone(focus) : null,
  });
}





const SUPER_EVENT_TYPE = {
  snapshot: "super.snapshot",
  nodes: "super.nodes",
  cleared: "super.cleared",
} as const;

function superEventType(
  kind: "snapshot" | "nodes" | "cleared",
): RuntimeEventType {
  return SUPER_EVENT_TYPE[kind] as unknown as RuntimeEventType;
}


function graphEventPayload(
  kind: "snapshot" | "nodes" | "cleared",
  graph: SuperGraph,
): Record<string, unknown> {
  if (kind === "snapshot") return { graph, graphId: graph.id };
  if (kind === "nodes")
    return {
      graphId: graph.id,
      nodes: graph.nodes,
      edges: graph.edges,
      rev: graph.rev,
      phase: graph.phase,
      verifyNodeId: graph.verifyNodeId,
      stages: graph.stages,
      artifacts: graph.artifacts,
      locks: graph.locks,
    };
  return { graphId: graph.id };
}


function superCodingConfig(): SuperCodingConfig {
  return getGlobalConfigForRuntime().superCoding ?? SUPER_DEFAULT_CONFIG;
}


function superCodingLimits(): { maxNodes: number; maxConcurrent: number } {
  const config = superCodingConfig();
  return { maxNodes: config.maxNodes, maxConcurrent: config.maxConcurrent };
}






function routeModel(taskType: SuperTaskType): string {
  return resolveSuperModel(superCodingConfig(), taskType).model;
}






const WAKE_RETRY_DELAY_MS = 250;


async function wakeCompletedParent(input: {
  parentSessionId: string;
  childSessionId: string;
  status: string;
  summary?: string | null;
  runId?: string;
}): Promise<void> {
  const parent = agentRuntimeStore.tryGetSession(input.parentSessionId);
  if (!parent) return;
  if (parent.sessionMetadata?.manualStop || parent.sessionMetadata?.runtimeControl) return;
  if (["failed", "cancelled", "interrupted", "stopping"].includes(parent.status)) return;
  const graph = input.runId
    ? storedGraph(input.parentSessionId, input.runId)
    : findSuperRunByChild(storedWorkspace(input.parentSessionId), input.childSessionId);
  if (!graph) return;
  const settledNode = graph.nodes.find(
    (node) => node.childSessionId === input.childSessionId,
  );
  const mapParent = settledNode?.mapParentId
    ? graph.nodes.find((node) => node.id === settledNode.mapParentId)
    : undefined;
  const reportedNode =
    mapParent?.status === "completed" ? mapParent : settledNode;
  const reportingFailure = graph.phase === "failed" && input.status === "failed";
  const reportingClosure =
    graph.phase === "done" &&
    input.status === "completed" &&
    Boolean(settledNode && settledNode.id === graph.verifyNodeId);
  const awaitingClose = input.status === "completed" && awaitingParentClose(graph);
  
  
  if (!reportingFailure && !reportingClosure && !awaitingClose) return;
  const reportedSummary =
    reportedNode && reportedNode.id !== settledNode?.id
      ? reportedNode.summary
      : input.summary ?? reportedNode?.summary;
  const nodeLabel = reportedNode?.id ?? input.childSessionId;
  const completedNodes = awaitingClose
    ? graph.nodes.filter((node) => node.status === "completed" && !node.mapParentId)
        .map((node) => {
          const child = node.childSessionId ? ` (${node.childSessionId})` : "";
          const summary = node.id !== reportedNode?.id && node.summary ? `: ${node.summary.slice(0, 240)}` : "";
          return `- ${node.id}${child}${summary}`;
        })
    : [];

  const message = [
    SUPER_CONTINUATION_PREFIX,
    `Run: ${graph.id}.`,
    `Child node ${nodeLabel} settled as ${input.status}.${reportingClosure ? ` Verification session: ${input.childSessionId}.` : ""}`,
    reportingFailure
      ? `The graph failed at that node${graph.phaseError ? ` (${graph.phaseError})` : ""}. Every queued node downstream of it was failed with it; nothing can start and \`super.close\` is a no-op.`
      : reportingClosure
        ? "The verification node completed and the graph is done: every node is settled, so `super.close` and `super.plan` have nothing left to do."
        : "Every planned node has settled and none is running. The run is still open and stays open until you close it.",
    reportedSummary ? `Summary: ${reportedSummary.slice(0, 2000)}` : "",
    completedNodes.length ? `Completed work:\n${completedNodes.join("\n").slice(0, 4000)}` : "",
    reportingFailure
      ? "Report the failure with its evidence. If the session is still in Super mode and the work must continue, reopen the graph with `super.plan` using new node ids."
      : reportingClosure
        ? "Report the finished work to the user now, including what verification accepted or rejected. If the session is still in Super mode and verification found work that must continue, reopen the graph with `super.plan`."
        : "Check the current graph before acting. If it still awaits close, review the delivered work and call `super.close` with this run ID. In Super mode you may also plan remaining work for this run.",
  ].filter(Boolean).join("\n");
  const messageSource = "system_injection" as const;
  const requestId = `super-parent-wake:${createHash("sha256").update(`${graph.id}:${graph.rev}`).digest("hex")}`;

  if (runtimeSessionControl.streamMode() === "authoritative") {
    try {
      if (await runtimeSessionControl.deliverRunInput({
        sessionId: input.parentSessionId,
        requestId,
        message,
        replaceKey: graph.id,
        wakeOnFinish: true,
      })) return;
    } catch (error) {
      logger.warn({ parentSessionId: input.parentSessionId, runId: graph.id, error },
        "[super] live parent delivery failed; queueing its decision");
    }
    
    await inputQueueRuntime.enqueue(input.parentSessionId, { message, messageSource });
    let dispatched = await runCoordinator.dispatchQueuedInput(
      input.parentSessionId,
    );
    let retried = false;
    if (!dispatched && parent.status === "completed" && !parent.activeRunId) {
      retried = true;
      await waitForRetry(WAKE_RETRY_DELAY_MS);
      dispatched = await runCoordinator.dispatchQueuedInput(input.parentSessionId);
    }
    if (!dispatched && parent.status === "completed")
      logger.warn(
        {
          parentSessionId: input.parentSessionId,
          childSessionId: input.childSessionId,
          retried,
        },
        "[super] parent wake-up remained queued",
      );
    return;
  }

  
  if (parent.status !== "completed") return;
  await runCoordinator.submit(
    input.parentSessionId,
    { message, messageSource },
    requestId,
    "continue",
  );
}

export function createSuperRuntimeDeps(
  options: SuperRuntimeAdapterOptions = {},
): SuperServiceDeps {
  return {
    async readGraph(sessionId) {
      return storedGraph(sessionId);
    },

    async readGraphs(sessionId) {
      return storedGraphs(sessionId);
    },

    async writeGraph(graph, expectedRev) {
      const workspace = storedWorkspace(graph.sessionId);
      const current = workspace.runs.find((run) => run.id === graph.id) ?? null;
      const actualRev = current?.rev ?? null;
      if ((actualRev ?? -1) !== expectedRev)
        throw new SuperGraphConflictError(graph.sessionId, expectedRev, actualRev);
      persistWorkspace(
        graph.sessionId,
        upsertSuperRun(workspace, structuredClone(graph), nowIso()),
      );
    },

    async clearGraph(sessionId) {
      
      agentRuntimeStore.updateSessionMetadata(sessionId, {
        superWorkspace: null,
        superGraph: null,
      });
    },

    async clearRun(sessionId, runId) {
      persistWorkspace(
        sessionId,
        removeSuperRun(storedWorkspace(sessionId), runId, nowIso()),
      );
    },

    publish(kind, graph) {
      const payload = graphEventPayload(kind, graph);
      
      emitRuntimeBusEvent({
        type: SUPER_EVENT_TYPE[kind],
        sessionId: graph.sessionId,
        patch: payload,
      });
      agentEventService.append({
        sessionId: graph.sessionId,
        type: superEventType(kind),
        summary:
          kind === "snapshot"
            ? `Super graph ${graph.phase} (rev ${graph.rev})`
            : kind === "nodes"
              ? `${graph.nodes.length} super node(s) (rev ${graph.rev})`
              : "Super graph cleared",
        payload,
        visibility: "user_visible",
      });
    },

    async startChild({ parentSessionId, node, brief }) {
      const input: ToolExecutionInput = {
        sessionId: parentSessionId,
        runId: null,
        stepId: null,
        toolCallId: `super:${node.id}`,
        toolId: "super.plan",
        category: "task",
        mutability: "task",
        args: {},
      };
      const flow = agentRuntimeStore.tryGetSession(parentSessionId)?.sessionMetadata?.flow as { assembly?: { swarm?: unknown } } | undefined;
      const swarm = flow?.assembly?.swarm === true;
      if (swarm && (node.taskType === "implement" || node.taskType === "docs") && !node.scope.length)
        throw new Error("A Swarm writing node needs its own non-empty workspace scope.");
      const readOnly = swarm && (node.taskType === "explore" || node.taskType === "review" || node.taskType === "design");
      
      const scope = node.scope.length
        ? subagentProfileSchema.shape.writeScope.parse(node.scope)
        : undefined;
      const { child, spec } = await createConfiguredSubagent(input, {
        prompt: brief,
        deliverable: node.deliverable,
        acceptanceCriteria: node.acceptance.length ? node.acceptance : undefined,
        profile: {
          ...(node.model ? { model: node.model } : {}),
          thinkingMode: "deep",
          ...(readOnly ? { access: "read-only" as const } : {}),
          ...(scope ? { writeScope: scope } : {}),
        },
      }, { pooledModel: false, independent: false, workflowExecutor: true });
      void (async () => {
        let outcome: Awaited<ReturnType<typeof runChildToCompletion>>;
        try {
          outcome = await runChildToCompletion(child.id, spec, {
            input: { reasoningEffort: node.effort },
          });
        } catch (error) {
          
          outcome = {
            spec,
            childSessionId: child.id,
            status: "failed",
            summary: null,
            error: error instanceof Error ? error.message : String(error),
          };
        }
        try {
          
          const persisted = readPersistedSubagentResult(child.id, parentSessionId);
          const childStatus = persisted?.status ?? outcome.status;
          const waiting = isSuperNodeWaiting(childStatus);
          await options.onChildSettled?.({
            parentSessionId,
            childSessionId: child.id,
            status: waiting ? childStatus : outcome.status,
            summary: waiting
              ? persisted?.summary ?? persisted?.error ?? outcome.summary
              : outcome.summary ?? outcome.error,
          });
        } catch (error) {
          
          logger.warn(
            { parentSessionId, childSessionId: child.id, error },
            "[super] child settlement notification failed",
          );
        }
      })();
      return { childSessionId: child.id };
    },

    wakeParent: wakeCompletedParent,

    async deliverToChild({ childSessionId, text, from }) {
      const sender = from === "main" ? "the parent session" : from === "user" ? "the user" : "a child node";
      const message = `[Super instruction from ${sender}]\n${text}`;
      const requestId = `super-node-message:${createHash("sha256").update(message).digest("hex")}`;
      const accepted = await runtimeSessionControl.deliverRunInput({
        sessionId: childSessionId,
        requestId,
        message,
        wakeOnFinish: true,
      });
      if (!accepted) throw new Error("The node no longer has a live run to receive this instruction.");
      return "queued";
    },

    async stopChild(childSessionId, reason) {
      await interruptAgentSessionsAndWait([childSessionId], reason);
      if (runtimeSessionControl.streamMode() === "authoritative")
        await runtimeSessionControl.stopSessionAuthoritative(
          childSessionId,
          "cancelled",
          reason,
        );
      else agentSessionRuntime.interrupt(childSessionId);
    },

    modelFor(taskType) {
      return routeModel(taskType);
    },

    limits: superCodingLimits,

    readChildSession(childSessionId) {
      
      const child = agentRuntimeStore.tryGetSession(childSessionId);
      if (!child) return null;
      const metadata = child.sessionMetadata?.subagentTask as
        | SubagentTaskMetadata
        | undefined;
      
      const supervised = Boolean(
        metadata &&
          (metadata.state ||
            metadata.phase ||
            metadata.lastProgressAt ||
            metadata.leaseExpiresAt),
      );
      return {
        status: child.status,
        summary: child.resultSummary ?? child.blockedReason ?? null,
        
        settledStatus: metadata?.state ?? null,
        
        liveness: supervised
          ? getSubagentLiveness(child.status, metadata)
          : undefined,
      };
    },

    




    async refreshChildSession(childSessionId) {
      await agentRuntimeStore.hydrateSessionSummary(childSessionId, true);
    },

    
    effortFor() {
      return "high";
    },

    now() {
      return nowIso();
    },
  };
}
