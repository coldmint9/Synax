import * as z from "zod/v4";
import type { AgentRun, RegisteredTool } from "./contracts.js";
import { AgentValidationError } from "./runtime-errors.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";

export const ACCEPTANCE_REVIEW_TOOL_ID = "acceptance.review";

const criterion = z.string().trim().min(1).max(4000);
export const acceptanceCriteriaSchema = z.array(criterion.max(300)).min(1).max(24);
const evidence = z.string().trim().min(1).max(800);
const itemSchema = z.discriminatedUnion("status", [
  z.object({ criterion, status: z.literal("pending") }).strict(),
  z.object({ criterion, status: z.literal("passed"), evidence }).strict(),
  z.object({ criterion, status: z.literal("blocked"), evidence, reason: evidence }).strict(),
]);

const reviewSchema = z.object({ items: z.array(itemSchema).min(1).max(60) }).strict();
type Review = z.infer<typeof reviewSchema>;


export async function acceptanceRun(sessionId: string, runId: string | null): Promise<AgentRun | null> {
  if (!runId) return null;
  const { run } = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
  const current = run as AgentRun | null;
  return current?.id === runId && current.metadata?.turnAcceptanceRequired === true ? current : null;
}

export function assertAcceptance(
  run: AgentRun | null,
  outcome: "done" | "blocked" | "either",
  required: readonly string[] = [],
): void {
  if (!run) return;
  const review = reviewSchema.safeParse(run.metadata.turnAcceptance);
  if (!review.success)
    throw new AgentValidationError("Review this turn's acceptance criteria with acceptance.review before finishing.");
  const items = new Map(review.data.items.map((item) => [item.criterion, item.status]));
  const outstanding = required.filter((name) => !items.has(name));
  for (const [name, status] of items) {
    if (status === "pending" || (outcome === "done" && status === "blocked")) outstanding.push(name);
  }
  if (outstanding.length)
    throw new AgentValidationError(`Still open: ${JSON.stringify(outstanding)}. Continue authorized verification. Record a blocker only if you cannot make further progress on that item.`);
  if (outcome === "blocked" && !review.data.items.some((item) => item.status === "blocked"))
    throw new AgentValidationError("A blocked outcome requires an acceptance item with the attempted check and the concrete missing prerequisite.");
}

function mergeReview(previous: unknown, review: Review): Review {
  const stored = reviewSchema.safeParse(previous);
  const items = new Map(stored.success ? stored.data.items.map((item) => [item.criterion, item]) : []);
  if (new Set(review.items.map((item) => item.criterion)).size !== review.items.length)
    throw new AgentValidationError("Acceptance criteria must be unique. Update an item by its original criterion.");
  for (const item of review.items) items.set(item.criterion, item);
  return reviewSchema.parse({ items: [...items.values()] });
}

export const acceptanceReviewTool: RegisteredTool = {
  id: ACCEPTANCE_REVIEW_TOOL_ID,
  label: "Review turn acceptance",
  description: "Record the in-scope criteria for this turn and their current status. Reuse each exact criterion when updating it; omitted criteria remain on the list. Use pending for work you can still do, passed with the actual result or observation, and blocked with what you tried and the specific missing prerequisite. Before ending, run all authorized checks you can. After further work, refresh the review and any evidence it invalidated.",
  category: "task",
  internalGate: "none",
  mutability: "read",
  resumeBehavior: "auto",
  inputSchema: reviewSchema,
  async execute(input) {
    const run = await acceptanceRun(input.sessionId, input.runId);
    if (!run) throw new AgentValidationError("Acceptance review requires the active run.");
    const review = mergeReview(run.metadata.turnAcceptance, reviewSchema.parse(input.args));
    await runtimeSessionControl.runPatch(input.sessionId, run.id, `acceptance:${input.toolCallId}`, {
      metadata: { turnAcceptance: review },
    });
    return {
      result: review,
      displaySummary: `Reviewed ${review.items.length} acceptance criteria`,
      artifacts: [],
    };
  },
};
