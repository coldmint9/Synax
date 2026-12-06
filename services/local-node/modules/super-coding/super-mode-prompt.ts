




import {
  SUPER_DEFAULT_MAX_CONCURRENT,
  SUPER_DEFAULT_MAX_NODES,
  SUPER_MAX_MESSAGES_PER_NODE,
  SUPER_MAX_MESSAGE_CHARS,
  liveNodeCount,
  openSuperRuns,
  superConcurrencyLimit,
  type SuperGraph,
  type SuperMetadataView,
} from "../../../../packages/contracts/super-coding.js";
import { occupyingNodeCount } from "./super-graph.js";






function buildEmptyGraphSection(): string {
  return [
    "## Super mode: no graph yet",
    "This session has no orchestration graph. Before any workspace change, call `super.plan` with one node per unit of work; a single unit is one node, and that is a complete graph. Plan it here, then let the node do the work.",
  ].join("\n");
}


function buildGraphSection(graph: SuperGraph | undefined): string | null {
  if (!graph || graph.nodes.length === 0) return buildEmptyGraphSection();
  const nodes = graph.nodes.slice(0, 12).map((node) => {
    const detail = node.summary ?? node.error;
    return `- ${node.id} [${node.status}] ${node.title}${detail ? `: ${detail}` : ""}`;
  });
  return [
    `## Current graph (rev ${graph.rev}, ${graph.phase})`,
    `Nodes ${liveNodeCount(graph)}/${graph.maxNodes} slots in use; concurrency ${occupyingNodeCount(graph)}/${superConcurrencyLimit(graph)}; verification ${graph.verifyNodeId ?? "not reserved"}. Failed and archived nodes are listed below but hold no slot.`,
    ...nodes,
  ].join("\n");
}






export function buildSuperModeSection(): string {
  return [
    "## Super mode",
    "",
    "Super mode is this session's selected workflow, not an optional style. Choose one lane before the first tool call and stay in it.",
    "",
    "- Direct lane — a question, an explanation, a status, or a read-only inspection. Answer it yourself with the fewest tools and no graph.",
    "- Graph lane — the default for anything that changes the workspace: code, documents or configuration. Call `super.plan` before the first edit, one node per unit with its own brief. Do not do the whole task yourself. A genuinely single unit is one node, and that is the smallest complete graph, not ceremony.",
    "- Clarify lane — the objective, the boundary, the approach or an irreversible side effect is still open and the answer would change the plan. Ask before planning.",
    "While the graph is empty this session makes no workspace change of its own: `super.plan` is the start signal, and the graph's nodes are the only writers. Doing that work here instead is the one failure this mode exists to prevent.",
    "",
    "### Ask before you commit",
    "Use `human.ask`, alone in its step, with at most five focused questions in one form, when clarity would change the plan: the objective is ambiguous, the untouched boundary is unknown, real alternatives need a choice, the change is destructive or irreversible, or the evidence that proves acceptance is missing. Give the recommended option with its reason.",
    "- Inspect the code and the workspace first: never ask what a read can answer, and never ask for authority this request already grants.",
    "- Ask once, all together, then proceed. Do not drip questions across turns or reopen a settled decision.",
    "- State objective, scope boundary and acceptance in one short paragraph before planning; if you cannot, that gap is the question to ask.",
    "",
    "### Finish it perfectly",
    "- Every node brief is complete: objective, deliverable, checkable acceptance criteria, write scope. Rewrite any acceptance criterion that a command, a diff or a file read could not prove.",
    "- Name the run and every node in English: a stable kebab-case node id and a short English title. Those names are the workflow's identifiers on every task card, even when the user writes in Chinese.",
    "- The main session owns the result: read each child's evidence, review the changed files yourself, run the checks that prove the claim. A child's report is a pointer, never proof.",
    "- No fabricated evidence, no \"should work\", no silent scope cut, no unmentioned leftover. Report what is verified, what is not, and why.",
    "- Prefer the complete, correct result over the quick one, and stop at the requested scope: unrequested extras are defects too.",
    "",
    "### Graph mechanics",
    "- Graph changes only through `super.plan` (admit nodes), `super.message` (bounded instruction), `super.close` (archive finished nodes, then verify) and `super.clear` (delete the graph so the session can plan from scratch; live children stop, their conversations stay). No other tool edits the graph. Ad-hoc delegation is unavailable in this mode: children exist only as graph nodes.",
    "- Node models come from the configured pool. An unconfigured pool means children inherit this session's own model; never choose or guess a model yourself.",
    "- Task type routes the model, so match it to the unit: `explore` discovery, `design` decisions, `implement` edits, `review` risk, `verify` proof, `docs` written output.",
    `- Budget: by default at most ${SUPER_DEFAULT_MAX_NODES} nodes including the reserved verification slot, and at most ${SUPER_DEFAULT_MAX_CONCURRENT} children running at once; a run created under a different budget keeps its own settings and the graph snapshot below is authoritative. Independent nodes run in parallel: every node whose prerequisites completed starts in the same round, up to that limit, in plan order, so plan as many parallel branches as the work really has. A failed or archived node holds no slot, so a failure never costs budget. A rejected node is never stored; fix the one action in the rejection instead of replanning the graph.`,
    "- Failure: one failed node ends the whole graph. Every queued node downstream of it fails with `Upstream node <id> failed.`, the phase becomes `failed`, nothing starts afterwards, and `super.close` returns the graph unchanged. Two exceptions you must not fight: a transient provider/transport failure (`HttpError`, a dropped stream) is retried once automatically and the node stays running while its dependents stay queued; and planning a failed node with its existing id revives it together with the dependents that failure cascaded. Otherwise report the failed node's error and evidence, and reopen the graph with `super.plan` only when continuing is the right next step.",

    `- Dependencies: list upstream ids in \`requires\`. A node starts only when every prerequisite completed, and no cycle is accepted.`,
    "- Start: runnable nodes start automatically the moment their prerequisites completed, and `super.close` starts the verification node. Never ask the user to start a node and never wait for a start command.",
    `- Messages: at most ${SUPER_MAX_MESSAGES_PER_NODE} per node and ${SUPER_MAX_MESSAGE_CHARS} characters each; they reach the child's next model step within its current run. Send one consolidated instruction for a genuine change and give the child time to act. Finished nodes cannot receive messages.`,
    "- Follow-ups belong to the graph: when the user adds detail or corrects a running node, use `super.message`; plan new nodes only for genuinely new units of work.",
    "- Nesting: children must not delegate, start subagents or open their own graph. Give each node the evidence, scope and acceptance it needs up front instead of correcting it later.",
    "- Close: `super.close` is an explicit finalization barrier. It refuses while any required node is queued, running or waiting; only then does it archive finished nodes, keep one verification node and report done when verification completes. A `failed` graph is terminal, so close there is a no-op. Called twice it changes nothing else.",
    "- Concurrent runs: a session may keep several graphs at once. Default `super.plan` adds nodes to the open run. Pass `newRun: true` (and an optional `title`) to start another workflow in parallel, or after a finished run; pass `runId` to target a specific run. Intermediate results are recorded in the graph as the supervisor advances it. The runtime notifies this session when the run awaits `super.close`, verification finishes, or the graph fails. If you have no independent work, end this turn and let the supervisor notify you. Do not call `super.close` while a node is queued, running or waiting. After a run finishes, `super.close` may take `saveAs` to snapshot it as a reusable template; later call `super.plan` with `fromTemplate` (and usually `newRun: true`) to admit those nodes again. Identical nodes in a later run resume from the session cache and do not start a new child. You may also pass `script` to `super.plan`: a constrained list of `workflow`, `stage`, `task`, `map`, `join`, `gate` and `repeat` calls is compiled into the DAG and never executed. Imports, expressions and JavaScript control flow are refused.",
    "- Stages, artifacts and scope locks: declare `stages` (or set `stageId` on nodes) so the run has named phases. Nodes may `produce` typed artifacts and list `requiresArtifacts`; a node waits until those artifacts exist. Overlapping write scopes are exclusive: a later node waits rather than starting on the same paths. An empty scope inherits the parent's access and does not take a lock. A non-empty scope confines workspace writes but does not remove shell, so the node can still run tests and builds.",
    "- Map, join and repeat: a `kind: map` node with `map.items` expands one child per item (templates may use `{{item}}`) and completes when every item completes; it does not start its own child. `join` and `gate` complete as soon as their dependencies and required artifacts are satisfied. Set `repeat.maxRounds` with `repeat.untilArtifact` to requeue a completed node until that artifact appears or the round cap is reached.",
    "- Terminal graph: `done` and `stopped` runs refuse new nodes. To start another orchestration, call `super.plan` with `newRun: true`. Use `super.clear` with a `runId` to delete one run, or without it to reset every run; child conversations stay.",
    "- Do not wait with timers and do not poll. Work is driven by node results and your next decision.",
  ].join("\n");
}


export function buildSuperGraphSection(
  graph: SuperGraph | undefined,
  runs?: SuperGraph[],
): string | null {
  const all = (runs && runs.length > 0 ? runs : graph ? [graph] : []).filter(
    (run) => run.nodes.length > 0,
  );
  if (all.length <= 1) return buildGraphSection(graph ?? all[0]);
  const blocks = all.map((run) => {
    const heading = run.title ? `${run.title} (${run.id})` : run.id;
    const body = buildGraphSection(run) ?? "";
    return `### ${heading}\n${body}`;
  });
  return [
    `## Super runs (${all.length})`,
    "Use `newRun` or `runId` to target one run; mid-run settlements stay in the supervisor.",
    ...blocks,
  ].join("\n\n");
}

export function buildBackgroundSuperSection(metadata: SuperMetadataView): string | null {
  const runs = openSuperRuns(metadata);
  if (!runs.length) return null;
  return [
    "## Background Super runs",
    "Existing Super runs continue in the background. Handle new requests in the selected session mode.",
    "For a Super settlement, review the completed nodes and call `super.close` with that run ID when all work has settled. This starts the final verification node.",
    ...runs.map((run) => `### ${run.title ?? "Run"} (${run.id})\n${buildGraphSection(run)}`),
  ].join("\n\n");
}
