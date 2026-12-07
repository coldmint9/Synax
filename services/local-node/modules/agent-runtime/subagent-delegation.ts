import * as z from "zod/v4";
import type { AgentSession, RegisteredTool, ToolExecutionInput, ToolExecutionResult } from "./contracts.js";
import { contentPartsSchema, type RuntimeContentPart } from "./content-parts.js";
import { subagentStartFields, type SubagentProfileConfig } from "./subagent-config.js";
import { subagentTemplates } from "./subagent-templates.js";
import { activeTurnReferences } from "./turn-reference-state.js";
import { buildSubagentChildInput, type BuildSubagentChildOptions } from "./subagent-profile.js";
import { writeInheritHints } from "./inherit-hints.js";
import { agentRuntimeStore } from "./session-store.js";
import { agentSessionRuntime } from "./session-runtime.js";
import { profileService } from "./profile-service.js";
import { AgentPermissionError, AgentRuntimeError, AgentValidationError } from "./runtime-errors.js";
import { bindAssets, sessionHasAsset, validateAssets } from "./media-assets.js";
import { runChildToCompletion, type SubagentSpec } from "./subagent-orchestrator.js";
import { subagentHoldsSlot } from "./subagent-control-broker.js";
import {
  resolvePooledSubagentModel,
  resolveRequestedSubagentModel,
} from "./subagent-models.js";

export const delegateArgsSchema = z.object({ ...subagentStartFields, contentParts: contentPartsSchema.optional() }).strict();
export type DelegateArgs = z.infer<typeof delegateArgsSchema>;

function resolveConfig(parentId: string, args: DelegateArgs): { profile: SubagentProfileConfig; templateId?: string;
  
  modelContext?: { templateName?: string } } {
  const selected = activeTurnReferences(parentId)?.subagentProfiles ?? [];
  if (selected.length && args.templateId && !selected.some(item => item.id === args.templateId))
    throw new AgentValidationError("Use one of the user-selected subagent templateId values for this turn.");
  if (!args.templateId && selected.length > 1)
    throw new AgentValidationError("Choose templateId from the user-selected subagents for this task.");
  const template = args.templateId
    ? selected.find(item => item.id === args.templateId) ?? subagentTemplates.get(args.templateId)
    : selected[0];
  if (template?.enabled === false) throw new AgentValidationError("This custom subagent is disabled.");
  const { id: _id, createdAt: _created, updatedAt: _updated, enabled: _enabled, ...base } = template ?? {};
  const requested = args.profile ?? {};
  if (base.access === "read-only" && requested.access === "inherit")
    throw new AgentPermissionError("A custom read-only subagent cannot be expanded to write access.");
  for (const key of ["capabilities", "skillIds", "mcpServerIds"] as const)
    if (base[key] && requested[key]?.some(id => !base[key]!.includes(id)))
      throw new AgentPermissionError(`Custom subagent ${key} cannot be expanded by delegation.`);
  if (base.writeScope && requested.writeScope?.some(scope => !base.writeScope!.some(allowed => scope === allowed || scope.startsWith(allowed.replace(/\/$/, "") + "/"))))
    throw new AgentPermissionError("Custom subagent writeScope cannot be expanded by delegation.");
  return { templateId: template?.id, modelContext: !requested.model?.trim() && base.model?.trim() ? { templateName: base.name } : undefined,
    profile: { ...base, ...requested,
    name: base.name ?? "Subagent",
    description: base.description ?? requested.description ?? "Complete the assigned task",
    instructions: [base.instructions, requested.instructions].filter(Boolean).join("\n\n") || "Complete the assigned task and report the result.",
  } };
}





function inheritParentHints(parent: AgentSession, child: AgentSession): void {
  const allowed = profileService.getForSession(child).allowedCapabilities;
  writeInheritHints(
    agentRuntimeStore,
    parent,
    child.id,
    allowed?.length ? new Set(allowed) : undefined,
  );
}

/** Most children one session may run at once. */
const MAX_CONCURRENT_SUBAGENTS = 3;

export async function createConfiguredSubagent(
  input: ToolExecutionInput,
  raw: DelegateArgs,
  


  options: Pick<BuildSubagentChildOptions, "independent" | "workflowExecutor"> & { pooledModel?: boolean } = {},
) {
  const { toolRegistry } = await import("./tool-registry.js");
  const args = delegateArgsSchema.parse(raw);
  const parent = agentRuntimeStore.getSession(input.sessionId);
  const { profile, templateId, modelContext } = resolveConfig(parent.id, args);
  
  const requestedModel = profile.model?.trim();
  if (requestedModel)
    profile.model = await resolveRequestedSubagentModel(parent.projectId, requestedModel, modelContext);
  else if (options.pooledModel !== false)
    profile.model = await resolvePooledSubagentModel(parent.projectId);
  else profile.model = undefined;
  
  const admitted = agentRuntimeStore.getSession(parent.id);
  const active = admitted.childSessionIds.map(id => agentRuntimeStore.tryGetSession(id))
    .filter(child => child && subagentHoldsSlot(child));
  if (active.length >= MAX_CONCURRENT_SUBAGENTS)
    throw new AgentValidationError(`Maximum concurrent subagents (${MAX_CONCURRENT_SUBAGENTS}) reached. Wait for a child to finish.`);
  if (args.contentParts) {
    validateAssets(args.contentParts, admitted.projectId);
    for (const part of args.contentParts)
      if (part.type !== "text" && !sessionHasAsset(admitted.id, part.assetId))
        throw new AgentPermissionError("Only parent-attached assets may be delegated.");
  }
  const prompt = [args.prompt, args.deliverable && `Deliverable: ${args.deliverable}`,
    args.acceptanceCriteria?.length && `Acceptance criteria:\n${args.acceptanceCriteria.map(item => `- ${item}`).join("\n")}`].filter(Boolean).join("\n\n");
  const child = agentSessionRuntime.create(buildSubagentChildInput(admitted, profile, prompt,
    profileService.getForSession(admitted), toolRegistry.listForSession(admitted.id), templateId,
    options));
  inheritParentHints(admitted, child);
  if (args.contentParts) {
    const parts: RuntimeContentPart[] = [{ type: "text", text: prompt }, ...args.contentParts];
    await bindAssets(child.id, parts, child.projectId);
    agentRuntimeStore.updateSessionMetadata(child.id, { initialContentParts: parts });
  }
  const spec: SubagentSpec = { profileId: "subagent", prompt, nodeId: child.nodeId, thinkingMode: child.thinkingMode, label: profile.name };
  return { child, spec };
}







export async function createInteractiveSideChat(parentSessionId: string, prompt: string, options?: { forkPreparing?: boolean }) {
  const { toolRegistry } = await import("./tool-registry.js");
  const parent = agentRuntimeStore.getSession(parentSessionId);
  const parentProfile = profileService.getForSession(parent);
  const config: SubagentProfileConfig = {
    name: "Side chat",
    description: "Temporary conversation beside the primary session.",
    instructions: "Answer the user in this temporary side conversation. Its context starts from a snapshot of the primary conversation taken when it opened, while the user only sees messages exchanged here. It shares the primary session's workspace, tools and permissions. Do not report a delegated task result and do not start child agents.",
    access: "inherit",
  };
  const input = buildSubagentChildInput(
    parent,
    config,
    prompt,
    parentProfile,
    toolRegistry.listForSession(parent.id, { includeGated: true }),
    undefined,
    { interactive: true },
  );
  const child = agentSessionRuntime.create(input, options);
  inheritParentHints(parent, child);
  return child;
}


function untilParentAborts<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) return work;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve, reject) => {
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export async function delegateSubagent(input: ToolExecutionInput): Promise<ToolExecutionResult> {
  const { child, spec } = await createConfiguredSubagent(input, input.args as DelegateArgs, { independent: true });
  
  const supervision = runChildToCompletion(child.id, spec, {
    onLiveness: input.onHeartbeat,
    input: {
      contentParts: agentRuntimeStore.getSession(child.id).sessionMetadata?.initialContentParts as RuntimeContentPart[] | undefined,
    },
  });
  const outcome = await untilParentAborts(supervision, input.abortSignal);
  if (!outcome) {
    void supervision.catch(() => undefined);
    
    throw new AgentRuntimeError(
      `Subtask ${child.id} keeps running independently after this turn stopped. ` +
        `Use subagent.lifecycle inspect or wait with this childSessionId for its result instead of delegating it again.`,
      "SUBAGENT_DETACHED",
      409,
    );
  }
  const status = agentRuntimeStore.getSession(child.id).status;
  const summary = outcome.summary ?? outcome.error ?? `Child session ended as ${status}.`;
  return { result: { taskId: child.id, childSessionId: child.id, childStatus: status,
    session: { id: child.id, profileId: "subagent", status }, status: outcome.status, summary, error: outcome.error,
    ...(outcome.facts ? { facts: outcome.facts } : {}) },
    displaySummary: `Subtask ${child.id} ${outcome.status}: ${summary}`,
    outcome: outcome.status === "completed" ? undefined : "failed",
    artifacts: [{ kind: "decision", title: "Subtask result", summary, risk: "low" }],
    followUpHints: ["Inspect the child result and continue the parent task."],
  };
}

export const subagentDelegateTool: RegisteredTool = {
  id: "subagent.delegate", label: "Delegate to Subagent",
  description: "Delegate a focused task to a general-purpose subagent. Automatically configure its profile or use a user-selected templateId. The tool starts the child and waits for its result before the parent continues. Several delegate calls in one step run in parallel. If the parent's turn stops first, the child keeps running independently.",
  progressiveDetails: "Configure the profile: description, instructions, capabilities, access, writeScope, skills, model and thinkingMode as needed. Omitted fields inherit the parent. profile.model takes an exact configured ref listed below; omit it to use the configured model pool, which falls back to the parent's model when no pool is configured. profile.thinkingMode is reasoning effort, never a model. Delegate automatically within current authorization; never ask the user to configure a role or approve an already-authorized delegation. Explicit parent restrictions still apply. Assign non-overlapping file ownership, preserve other agents' edits, and use subagent.lifecycle start for background work. Up to 3 active children; children cannot delegate.",
  category: "task", internalGate: "task", mutability: "task", resumeBehavior: "auto",
  inputSchema: delegateArgsSchema,
  execute: delegateSubagent,
};
