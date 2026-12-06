import * as z from "zod/v4";
import {
  SUPER_MAX_REPEAT_ROUNDS,
  SUPER_TASK_TYPES,
  type SuperCommandResult,
  type SuperGraph,
} from "../../../../packages/contracts/super-coding.js";
import type {
  RegisteredTool,
  ToolExecutionResult,
} from "../agent-runtime/contracts.js";
import type { SuperService } from "./super-service.js";


const maxRawMessageChars = 20_000;

export const superPlanNodeSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe(
      "Stable English kebab-case node id, unique inside the graph (e.g. verify-toolbar-chip). It also names the workflow step on task cards.",
    ),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe(
      "Short English node label shown on every task card. Always write it in English, whatever language the user writes in.",
    ),
  taskType: z
    .enum(SUPER_TASK_TYPES)
    .describe("Task type; it selects the routed model from the model pool."),
  objective: z
    .string()
    .trim()
    .min(1)
    .max(4_000)
    .describe("What this node must achieve, in one or two sentences."),
  deliverable: z
    .string()
    .trim()
    .min(1)
    .max(4_000)
    .describe("Concrete output the child must return."),
  acceptance: z
    .array(z.string().trim().min(1).max(1_000))
    .max(20)
    .optional()
    .describe("Checkable acceptance criteria copied into the child brief."),
  scope: z
    .array(z.string().trim().min(1).max(1_024))
    .max(20)
    .optional()
    .describe(
      "Workspace-relative write scope; empty inherits the parent's access. A non-empty scope locks those paths for this node and rejects writes outside them, while keeping shell available for tests and builds.",
    ),
  requires: z
    .array(z.string().trim().min(1).max(64))
    .optional()
    .describe("Ids of upstream nodes this node depends on."),
  stageId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Optional stage this node belongs to."),
  produces: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(128),
        kind: z.enum(["summary", "diff", "file", "finding", "plan", "other"]),
        title: z.string().trim().min(1).max(200),
        ref: z.string().trim().min(1).max(2_000).optional(),
      }),
    )
    .max(20)
    .optional()
    .describe("Typed artifacts this node will publish when it completes."),
  requiresArtifacts: z
    .array(z.string().trim().min(1).max(128))
    .max(40)
    .optional()
    .describe("Artifact ids that must exist before this node may start."),
  kind: z
    .enum(["task", "map", "join", "gate", "repeat"])
    .optional()
    .describe("Controller kind; omit for an ordinary task. map expands items, join/gate complete without a child."),
  map: z
    .object({
      items: z.array(z.string().trim().min(1).max(1_024)).min(1).max(20),
      title: z.string().trim().min(1).max(200).optional(),
      objective: z.string().trim().min(1).max(4_000).optional(),
      deliverable: z.string().trim().min(1).max(4_000).optional(),
      taskType: z.enum(SUPER_TASK_TYPES).optional(),
      scope: z.array(z.string().trim().min(1).max(1_024)).max(20).optional(),
      produces: z
        .array(
          z.object({
            id: z.string().trim().min(1).max(128),
            kind: z.enum(["summary", "diff", "file", "finding", "plan", "other"]),
            title: z.string().trim().min(1).max(200),
            ref: z.string().trim().min(1).max(2_000).optional(),
          }),
        )
        .max(20)
        .optional(),
    })
    .optional()
    .describe("Fan-out list for a map node. Templates may use {{item}}."),
  repeat: z
    .object({
      maxRounds: z.number().int().min(1).max(SUPER_MAX_REPEAT_ROUNDS),
      untilArtifact: z.string().trim().min(1).max(128).optional(),
    })
    .optional()
    .describe("Requeue the node after completion until untilArtifact exists or maxRounds is reached."),
});

export const superPlanArgsSchema = z
  .object({
  nodes: z
    .array(superPlanNodeSchema)
    .min(1)
    .optional()
    .describe(
      "Nodes to admit in order; a rejected node is never written and the accepted prefix stays. Optional when fromTemplate is set.",
    ),
  fromTemplate: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Admit the nodes of a template previously saved with super.close saveAs or saveTemplate."),
  script: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .optional()
    .describe("Constrained workflow script compiled into DAG nodes. It is never executed; only workflow, stage, task, map, join, gate and repeat calls are allowed."),
  newRun: z
    .boolean()
    .optional()
    .describe(
      "When true, admit these nodes into a new concurrent run instead of the open graph. Required to start another workflow after one has finished, or to run a second graph in parallel.",
    ),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Short English workflow title for a new run, shown in the background-tasks pane and on task cards. Always write it in English, whatever language the user writes in.",
    ),
  runId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe("Add nodes to this existing run; do not combine with newRun."),
  stages: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(64),
        title: z.string().trim().min(1).max(200),
        nodeIds: z
          .array(z.string().trim().min(1).max(64))
          .default([]),
      }),
    )
    .max(20)
    .optional()
    .describe("Named phases inside the run; node stageId values are also attached automatically."),
})
  .refine(
    (value) =>
      Boolean((value.nodes && value.nodes.length > 0) || value.fromTemplate || value.script),
    { message: "Provide nodes, fromTemplate, script, or a combination." },
  );

export const superMessageArgsSchema = z.object({
  nodeId: z.string().trim().min(1).max(64).describe("Target node id."),
  text: z
    .string()
    .trim()
    .min(1)
    .max(maxRawMessageChars)
    .describe(
      "Instruction for the node's child session; delivered at its next turn boundary.",
    ),
  runId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe("Run that owns the node; omit when the node id is unique in the session."),
});

export const superCloseArgsSchema = z.object({
  runId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe("Close this run; omit to close the focus run."),
  saveAs: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Save this run as a reusable template under this title after close succeeds."),
});

export const superClearArgsSchema = z.object({
  runId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe("Delete this run only; omit to clear every run in the session."),
});

export type SuperPlanArgs = z.infer<typeof superPlanArgsSchema>;
export type SuperMessageArgs = z.infer<typeof superMessageArgsSchema>;

export const superToolIds = [
  "super.plan",
  "super.message",
  "super.close",
  "super.clear",
] as const;

function toolResult(
  result: SuperCommandResult,
  okSummary: string,
): ToolExecutionResult {
  return {
    result,
    displaySummary: result.ok
      ? okSummary
      : `${result.code ?? "REJECTED"}: ${result.message ?? ""}`.trim(),
    outcome: result.ok ? undefined : "failed",
    artifacts: [],
  };
}


function runningNodeDelta(
  before: SuperGraph | undefined,
  after: SuperGraph | undefined,
): number {
  if (!after) return 0;
  const previous = new Map(
    (before?.nodes ?? []).map((node) => [node.id, node.status]),
  );
  return after.nodes.filter(
    (node) => node.status === "running" && previous.get(node.id) !== "running",
  ).length;
}

export function createSuperTools(service: SuperService): RegisteredTool[] {
  return [
    {
      id: "super.plan",
      label: "Plan Super Nodes",
      description:
        "Admit bounded subagent nodes into the session's super graph, or into a new concurrent run when newRun is true. Pass fromTemplate to reuse a previously saved workflow, or script to compile a constrained workflow script into DAG nodes (the script is never executed). Runnable nodes start immediately, so planning is also the start signal. Duplicate ids, missing parents, cycles and a full budget are refused with exactly one next action, and a refused node is never written. Each run holds at most maxNodes nodes, one of which is reserved for the final verification node; a failed or archived node keeps its record but frees its slot.",
      progressiveDetails:
        "Each node becomes one subagent session. List upstream ids in requires; a node may only start after those nodes completed, and it starts by itself at that moment. Do not ask the user to start nodes. Default plans add to the open run; pass newRun to start a second workflow in parallel or after a finished run, and pass runId to target a specific open run. Use super.message for bounded instructions and super.close to archive finished nodes; close starts the single verification node automatically. A failed node leaves the budget on its own, so plan a replacement node for work that still has to happen instead of waiting on it. Nodes are never merged, deduplicated or split automatically.",
      category: "task",
      internalGate: "task",
      mutability: "task",
      resumeBehavior: "auto",
      inputSchema: superPlanArgsSchema,
      async execute(input) {
        const args = superPlanArgsSchema.parse(input.args);
        const planned = await service.plan({
          sessionId: input.sessionId,
          nodes: args.nodes,
          fromTemplate: args.fromTemplate,
          script: args.script,
          newRun: args.newRun,
          title: args.title,
          runId: args.runId,
          stages: args.stages,
        });
        if (!planned.ok) return toolResult(planned, "");
        const advanced = await service.advance(
          input.sessionId,
          planned.graph?.id,
        );
        const graph = advanced.graph ?? planned.graph;
        const plannedCount = args.nodes?.length ?? planned.graph?.nodes.length ?? 0;
        return {
          result: { ok: true, graph },
          displaySummary: advanced.ok
            ? `Planned ${plannedCount} super node(s); ${runningNodeDelta(planned.graph, graph)} running.`
            : `Planned ${plannedCount} super node(s), but some could not start: ${advanced.code ?? "ERROR"} ${advanced.message ?? ""} The graph is saved; do not replan it.`.trim(),
          artifacts: [],
        };
      },
    },
    {
      id: "super.message",
      label: "Message Super Node",
      description:
        "Send one bounded instruction to a running super node's child session. It reaches the next model step in the child's current run. Each node accepts a limited number of messages.",
      progressiveDetails:
        "Use nodeId from super.plan output or the graph snapshot. A node must have a child session already. Send a consolidated correction to the specific live node that needs it. Repeating an already accepted instruction changes nothing.",
      category: "task",
      internalGate: "task",
      mutability: "task",
      resumeBehavior: "auto",
      inputSchema: superMessageArgsSchema,
      async execute(input) {
        const args = superMessageArgsSchema.parse(input.args);
        return toolResult(
          await service.message({
            sessionId: input.sessionId,
            nodeId: args.nodeId,
            from: "main",
            text: args.text,
            runId: args.runId,
          }),
          `Sent a message to ${args.nodeId}.`,
        );
      },
    },
    {
      id: "super.close",
      label: "Close Super Graph",
      description:
        "When every required work node has actually settled, archive the finished nodes, then reuse or create the single verification node and start it. Refuse close while any work node is queued, running or waiting. Idempotent: repeated calls keep one verification node, and the graph becomes done once that node completed. The verification slot is reserved, so close is never blocked by the node budget.",
      progressiveDetails:
        "Call close when the deliverable is ready. Archived nodes keep their data for audit and stop consuming budget; the verification node has no prerequisites, so it can start immediately. Pass saveAs to snapshot the run as a reusable template for a later super.plan fromTemplate call.",
      category: "task",
      internalGate: "task",
      mutability: "task",
      resumeBehavior: "auto",
      inputSchema: superCloseArgsSchema,
      async execute(input) {
        const args = superCloseArgsSchema.parse(input.args ?? {});
        const closed = await service.close({
          sessionId: input.sessionId,
          runId: args.runId,
          saveAs: args.saveAs,
        });
        if (!closed.ok) return toolResult(closed, "");
        const advanced = await service.advance(
          input.sessionId,
          closed.graph?.id ?? args.runId,
        );
        const graph = advanced.graph ?? closed.graph;
        return {
          result: { ok: true, graph },
          displaySummary: advanced.ok
            ? "Closed the super graph and started verification."
            : `Closed the super graph, but verification did not start: ${advanced.code ?? "ERROR"} ${advanced.message ?? ""}`.trim(),
          artifacts: [],
        };
      },
    },
    {
      id: "super.clear",
      label: "Clear Super Graph",
      description:
        "Delete one run, or every Super run in this session, after stopping its live children, so orchestration can start from an empty state. Idempotent: a session without a graph is already clear. Child conversation transcripts are kept; the graph, node records and channel logs are removed.",
      progressiveDetails:
        "Pass runId to clear one run and leave the others. Omit it to reset the whole orchestration. Use it when the user asks to clear or reset, or when a run is terminal and the requested work is genuinely new. It deletes orchestration data only. Never use it to hide a failed node's evidence: report that failure before clearing.",
      category: "task",
      internalGate: "task",
      mutability: "task",
      resumeBehavior: "auto",
      inputSchema: superClearArgsSchema,
      async execute(input) {
        const args = superClearArgsSchema.parse(input.args ?? {});
        return toolResult(
          await service.clear({ sessionId: input.sessionId, runId: args.runId }),
          args.runId ? `Cleared super run ${args.runId}.` : "Cleared the super graph.",
        );
      },
    },
  ];
}
