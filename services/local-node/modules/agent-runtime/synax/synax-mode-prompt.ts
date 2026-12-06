import { buildGoalRuntimeState } from "../goal-runtime.js";
import {
  getSessionUserPrompt,
  isAgentDockSource,
} from "../session-metadata.js";
import type {
  SynaxSessionMetadata,
  SynaxSessionMode,
} from "./synax-session-mode.js";

export interface SynaxModePromptContext {
  mode: SynaxSessionMode;
  metadata: SynaxSessionMetadata;
  prompt: string;
}

export abstract class SynaxModePromptStrategy {
  abstract readonly mode: SynaxSessionMode;

  abstract buildSection(context: SynaxModePromptContext): string | null;

  



  buildRuntimeState?(context: SynaxModePromptContext): string | null;

  
  buildBackgroundState?(context: SynaxModePromptContext): string | null;
}

class ChatModePromptStrategy extends SynaxModePromptStrategy {
  readonly mode = "chat" as const;

  buildSection(context: SynaxModePromptContext): string | null {
    return [
      "Session mode: chat. Use plan.propose for complex or planning requests. Chat ends each turn; it never continues on its own.",
      "plan.propose only saves a proposal. If the current user request already authorizes implementation, call plan.execute and continue verification without asking again. If the user asks only for analysis or a plan, return that result.",
    ]
      .filter(Boolean)
      .join("\n");
  }
}

class PlanModePromptStrategy extends SynaxModePromptStrategy {
  readonly mode = "plan" as const;
  buildSection(context: SynaxModePromptContext): string {
    const lines = [
      "Session mode: plan.",
      "Use human.ask for material unresolved decisions, then plan.propose for a versioned proposal with acceptance criteria. Writes and execution are available in this mode: a saved proposal is advisory until the user acts on it, so never refuse an authorized change because the plan is unapproved.",
      "When the user explicitly asks to execute a deferred plan, call plan.execute. Execution returns to chat; it does not opt the user into goal mode. Use mode.switch only when the user explicitly asks for a different workflow mode.",
      "Control tools occupy a step alone; child work inherits plan mode.",
    ];
    return lines.join("\n");
  }
}

class GoalModePromptStrategy extends SynaxModePromptStrategy {
  readonly mode = "goal" as const;

  buildSection(context: SynaxModePromptContext): string | null {
    const lines = [
      "Session mode: goal. Keep working toward the goal across rounds until its done-condition is met. The current goal is in the runtime state.",
      'If the goal has no done-condition yet, first call goal.update(action="define", doneWhen=..., acceptanceCriteria=...). Cover all requested outcomes and the checks that prove the changed behavior. Preserve the user\'s acceptance scope.',
      "Each round: check the current state against the done-condition, then make the smallest change that moves it, with evidence (a test, a command, an observation).",
      'Before goal.update(action="done") or goal.update(action="blocked"), use acceptance.review with every exact goal criterion and fresh evidence. Only the user can change the done-condition.',
      'Use goal.update(action="blocked", reason=...) only for a real dead end the user must resolve (missing access, a decision only they can make). Slow progress or a hard problem is not a blocker.',
      "If a work round needs to yield, review its criteria and label any remaining actionable work as pending. The runtime starts the next round automatically. Continue to own the work across rounds.",
      "goal.update is a control tool: it must be the only call in its step.",
    ];
    return lines.join("\n");
  }
}

function buildStoredPlanSection(
  metadata: Record<string, unknown>,
): string | null {
  const plan = metadata.plan;
  if (!plan || typeof plan !== "object") return null;
  const value = plan as {
    revision?: unknown;
    status?: unknown;
    title?: unknown;
    objective?: unknown;
    steps?: Array<{ title?: unknown; description?: unknown }>;
    acceptanceCriteria?: unknown;
  };
  if (typeof value.title !== "string" || typeof value.objective !== "string")
    return null;
  const lines = [
    "## Saved plan",
    `Revision: ${typeof value.revision === "number" ? value.revision : "unknown"}`,
    `Status: ${typeof value.status === "string" ? value.status : "unknown"}`,
    `Title: ${value.title}`,
    `Objective: ${value.objective}`,
  ];
  const steps = Array.isArray(value.steps) ? value.steps : [];
  if (steps.length) {
    lines.push(
      `Steps (${Math.min(steps.length, 12)} of ${steps.length}):`,
      ...steps
        .slice(0, 12)
        .map(
          (step, index) =>
            `- ${index + 1}. ${typeof step.title === "string" ? step.title : "Untitled step"}${typeof step.description === "string" ? `: ${step.description.slice(0, 500)}` : ""}`,
        ),
    );
  }
  const criteria = Array.isArray(value.acceptanceCriteria)
    ? value.acceptanceCriteria.filter(
        (criterion): criterion is string => typeof criterion === "string",
      )
    : [];
  if (criteria.length) {
    lines.push(
      `Acceptance criteria (${Math.min(criteria.length, 12)} of ${criteria.length}):`,
      ...criteria
        .slice(0, 12)
        .map((criterion) => `- ${criterion.slice(0, 500)}`),
    );
  }
  lines.push(
    value.status === "approved"
      ? "This revision is approved. Mode changes do not discard its acceptance requirements."
      : "Saved, not executing. Execution requires plan.execute after explicit user intent or the plan approval interaction.",
  );
  return lines.join("\n");
}

class PlanNodeModePromptStrategy extends SynaxModePromptStrategy {
  readonly mode = "plan_node" as const;

  buildSection(context: SynaxModePromptContext): string | null {
    const lines = [
      "Session mode: plan_node.",
      "Execute one bounded plan node. Prefer minimal, focused diffs.",
      "Explain blockers clearly if you cannot finish.",
    ];
    return lines.join("\n");
  }
}

export class SynaxModePromptRegistry {
  private readonly strategies = new Map<
    SynaxSessionMode,
    SynaxModePromptStrategy
  >();

  constructor() {
    for (const strategy of [
      new ChatModePromptStrategy(),
      new PlanModePromptStrategy(),
      new GoalModePromptStrategy(),
      new PlanNodeModePromptStrategy(),
    ]) {
      this.strategies.set(strategy.mode, strategy);
    }
  }

  



  register(strategy: SynaxModePromptStrategy): void {
    this.strategies.set(strategy.mode, strategy);
  }

  resolve(mode: SynaxSessionMode): SynaxModePromptStrategy {
    return this.strategies.get(mode) ?? new ChatModePromptStrategy();
  }

  buildSection(context: SynaxModePromptContext): string | null {
    return this.resolve(context.mode).buildSection(context);
  }

  buildRuntimeState(context: SynaxModePromptContext): string[] {
    const sections = [this.resolve(context.mode).buildRuntimeState?.(context) ?? ""];
    for (const strategy of this.strategies.values()) {
      if (strategy.mode === context.mode) continue;
      const section = strategy.buildBackgroundState?.(context);
      if (section) sections.push(section);
    }
    return sections;
  }
}

export const synaxModePromptRegistry = new SynaxModePromptRegistry();


export function buildSynaxRuntimeState(
  context: SynaxModePromptContext,
): string {
  const lines = [
    buildStoredPlanSection(context.metadata as Record<string, unknown>),
  ];
  if (context.mode === "goal") {
    const goal = buildGoalRuntimeState(context.metadata as Record<string, unknown>);
    const userPrompt = getSessionUserPrompt(context.metadata) ?? context.prompt;
    if (goal) lines.push(goal);
    else if (userPrompt) lines.push(`Objective: ${userPrompt}`);
  }
  if (context.mode === "plan_node") {
    if (context.metadata.planNodeTitle)
      lines.push(`Plan node: ${context.metadata.planNodeTitle}`);
    if (context.prompt.trim())
      lines.push("## Node Task", context.prompt.trim());
  }
  lines.push(...synaxModePromptRegistry.buildRuntimeState(context));
  return lines.filter(Boolean).join("\n");
}
