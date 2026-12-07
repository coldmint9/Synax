import { browserToolId } from "../../../mcp/browser/browser-manifest.js";
import { asSchema } from "../../infrastructure/llm-runtime/tool-schema.js";
import type { AgentRun, StreamTurnRequest } from "./contracts.js";
import { agentRuntimeStore as store } from "./session-store.js";
import { profileService } from "./profile-service.js";
import { toolRegistry } from "./tool-registry.js";
import { modelCanUseTool } from "./tool-mount-policy.js";
import { controlToolError } from "./control-policy.js";
import { INVALID_TOOL_ID } from "./tool-invalid.js";
import { getGlobalConfigForRuntime, readMemorySettings } from "../../infrastructure/runtime/config/config-store.js";
import { buildLoopToolSet } from "./loop-ai-tools.js";
import { wireToolDescription } from "./wire-description.js";
import { logPromptAttribution } from "./prompt-attribution.js";
import { renderInheritHintsSection } from "./inherit-hints.js";
import { renderLateMcpMountSection } from "./tools/mcp.js";
import { waitUpTo } from "./wait-up-to.js";
import { collectContextContributions, listContextContributors, type ContextContribution } from "./context-contributors.js";
import { memoryHostWritable, syncMemoryRegistration, writeMemoryThroughHost } from "./memory-host-bridge.js";
import { MEMORY_STANDING_BUDGET_TOKENS } from "../../../../packages/memory/src/service.js";
import { analyzeCorrectionForRun, correctionLogger } from "./memory-correction.js";
import { requestParentMemoryWrite } from "../../infrastructure/runtime/ipc/memory-write-request.js";
import { buildContributionQuery } from "./memory-query.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import { skillAgentBridge } from "../skills/agent-bridge.js";
import { indexProjectRules, loadProjectRuleFragments } from "./synax/synax-instructions.js";
import { resolveSessionWorkDir } from "./tools/workspace.js";
import { buildLoopSystemPrompt, projectReferenceBlocks } from "./loop-prompt.js";
import { buildMcpPromptSection, buildMcpRoutingSection } from "./mcp-prompt-guidance.js";
import { nativeCapabilitiesEnabled } from "./native-capabilities/policy.js";
import { warmupMcpForSession } from "../../infrastructure/mcp/mcp-session-tool-provider.js";
import { effectiveMcpServers } from "../../infrastructure/mcp/effective-mcp-servers.js";
import { capabilityViewForServer } from "../../infrastructure/mcp/mcp-capability-view.js";
import { mcpClientManager, mcpLaunchIdentityConfig } from "../../infrastructure/mcp/mcp-client-manager.js";
import { builtinPrefetchState } from "../../infrastructure/runtime/config/builtin-mcp-prefetch-state.js";
import { builtinWarmState } from "../../infrastructure/mcp/builtin-mcp-warm.js";
import { SERENA_MCP_ID } from "../../infrastructure/runtime/config/builtin-mcp-servers.js";
import { readSessionPermissionConfig } from "./session-permissions.js";
import { synaxAgent } from "./synax/index.js";
import { buildRuntimeEnvironment } from "./prompt-environment.js";
import { buildWorkspaceGitSnapshotSection } from "./workspace-git-snapshot.js";
import { ensureHostFacts } from "./host-facts.js";
import { workRuntime } from "./work-runtime.js";
import { conversationGitContextMessage } from "./conversation-git/context.js";
import { subagentContextMessage } from "./subagent-context.js";
import { subagentModelGuidance } from "./subagent-models.js";
import { buildProjectBuildInstructions } from "./project-build-instructions.js";
import { activeTurnReferences, effectiveTurnMcpIds, pendingTurnReferenceSkillLoads } from "./turn-reference-state.js";
import { presentationDecision, pendingPresentationSkillLoads } from "./presentation-runtime.js";
import { pendingPerfDisciplineSkillLoads } from "./perf-discipline-loads.js";
import { resolveDefaultWorkflowSkill } from "./default-workflow-skill.js";
import { projectedToolApproval } from "./session-engine-approval.js";
import { loadedSkillContext } from "./skill-context.js";
import { measureContextPrompt } from "./context-measure.js";
import { freezeSystemPrompt } from "./system-prompt-freeze.js";
import { runAccountScopes } from "./prompt-account-scope.js";


const FROZEN_PREFIX_SECTIONS_METADATA = "frozenPrefixSections";
const FROZEN_PREFIX_SECTIONS_VERSION = 3;

interface FrozenPrefixSections {
  version: number;
  rulesIndex: string | null;
  mcp: string | null;
  skills: string | null;
}

function snapshotFrozenPrefixSections(
  runtimeStore: typeof store,
  sessionId: string,
  computed: FrozenPrefixSections,
): FrozenPrefixSections {
  const stored = runtimeStore.getSession(sessionId).sessionMetadata?.[FROZEN_PREFIX_SECTIONS_METADATA] as FrozenPrefixSections | undefined;
  if (
    stored &&
    typeof stored === "object" &&
    stored.version === FROZEN_PREFIX_SECTIONS_VERSION
  ) {
    return stored;
  }
  runtimeStore.updateSessionMetadata(sessionId, { [FROZEN_PREFIX_SECTIONS_METADATA]: computed });
  return computed;
}


const SUBAGENT_DELEGATION_TOOL_IDS = new Set(["subagent.delegate", "subagent.lifecycle"]);

async function nativeTools(sessionId: string) {
  const session = store.getSession(sessionId);
  const profile = profileService.getForSession(session);
  const allowed = toolRegistry.listForSession(sessionId).filter(tool => modelCanUseTool(profile, tool) &&
    !(tool.id === "webSearch" && getGlobalConfigForRuntime().webSearch.routing === "disabled"));
  const capabilities = await toolRegistry.capabilities.project(sessionId, allowed, effectiveTurnMcpIds(sessionId));
  const definitions = capabilities.tools.filter(tool => !["code.run", "code.tools"].includes(tool.id));
  const names = buildLoopToolSet(definitions, undefined, { stableNames: true });
  
  const subagentModels = definitions.some(tool => SUBAGENT_DELEGATION_TOOL_IDS.has(tool.id))
    ? await subagentModelGuidance(session.projectId)
    : null;
  const tools = await Promise.all(definitions.map(async tool => {
    const name = names.resolveModelToolName(tool.id)!;
    return { name, runtimeName: tool.id,
      description: [wireToolDescription(tool.description),
        SUBAGENT_DELEGATION_TOOL_IDS.has(tool.id) ? subagentModels : null].filter(Boolean).join(" "),
      inputSchema: await asSchema(names.tools[name].inputSchema).jsonSchema };
  }));
  return { tools, capabilities, availableToolIds: allowed.map(tool => tool.id) };
}


export async function warmupNativeStepContext(sessionId: string): Promise<void> {
  const { tools } = await nativeTools(sessionId);
  await ensureHostFacts();
  await measureContextPrompt({ sessionId, tools, systemPrompt: "", prompt: [] });
}











export function assertChildToolSetNotEmpty(
  session: { id: string; parentSessionId: string | null },
  tools: readonly { runtimeName: string }[],
  reason: () => string,
): void {
  if (!session.parentSessionId) return;
  if (tools.some((tool) => tool.runtimeName !== INVALID_TOOL_ID)) return;
  throw new Error(
    `Child session ${session.id} resolved no usable tool, so this request would carry no tool definitions and the model could only answer with a call it cannot make: ${reason()}`,
  );
}







const emptyInjectionReported = new Set<string>();
const MEMORY_INITIAL_RECALL_METADATA = "memoryInitialRecall";
const MEMORY_CORRECTION_METADATA = "memoryCorrectionChecked";

const MEMORY_CORRECTION_TIMEOUT_MS = 6_000;
const MEMORY_REFERENCE_MAX_BLOCKS = 4;

const CORRECTION_CONTEXT_MESSAGES = 8;


function claimRunMemoryWork(
  runId: string,
  stepIndex: number,
  key: typeof MEMORY_INITIAL_RECALL_METADATA | typeof MEMORY_CORRECTION_METADATA,
  pendingMetadata?: AgentRun["metadata"],
): boolean {
  if (pendingMetadata) {
    if (pendingMetadata[key]) return false;
    pendingMetadata[key] = { stepIndex };
    return true;
  }
  try {
    const run = store.getRun(runId);
    if (run.metadata[key]) return false;
    store.updateRun(runId, { metadata: { [key]: { stepIndex } } });
    return true;
  } catch {
    return false;
  }
}


async function boundedCorrectionAnalysis<T>(work: Promise<T>): Promise<T | null> {
  
  void work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), MEMORY_CORRECTION_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function correctionMessagesOf(
  messages: readonly { role: string; content: string }[],
): { role: "user" | "assistant"; content: string }[] {
  const turns: { role: "user" | "assistant"; content: string }[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (!message.content.trim()) continue;
    turns.push({ role: message.role, content: message.content });
  }
  return turns.slice(-CORRECTION_CONTEXT_MESSAGES);
}









async function attributeRunPushback(input: {
  sessionId: string;
  runId: string;
  projectId: string;
  subjectId: string;
  prompt: string;
  messages: readonly { role: string; content: string }[];
  stepIndex: number;
}): Promise<void> {
  if (!claimRunMemoryWork(input.runId, input.stepIndex, MEMORY_CORRECTION_METADATA)) return;
  try {
    await boundedCorrectionAnalysis(
      analyzeCorrectionForRun(
        {
          sessionId: input.sessionId,
          runId: input.runId,
          projectId: input.projectId,
          userText: input.prompt,
          recentMessages: correctionMessagesOf(input.messages),
        },
        {
          
          writer: memoryHostWritable() ? writeMemoryThroughHost : requestParentMemoryWrite,
          subjectId: input.subjectId,
          logger: correctionLogger,
        },
      ),
    );
  } catch (error) {
    logger.warn(
      `[memory-correction] first-step attribution failed; the turn continues: ${String(error)}`,
    );
  }
}


interface MemoryReferenceBlock {
  id: string;
  title: string;
  source: string;
  content: string;
  tokens: number;
}








function boundedReferenceBlocks(blocks: readonly MemoryReferenceBlock[]): MemoryReferenceBlock[] {
  const kept: MemoryReferenceBlock[] = [];
  let tokens = 0;
  for (const block of blocks) {
    if (kept.length >= MEMORY_REFERENCE_MAX_BLOCKS) break;
    if (block.tokens > 0 && tokens + block.tokens > MEMORY_STANDING_BUDGET_TOKENS) break;
    kept.push(block);
    tokens += block.tokens;
  }
  return kept;
}










function memoryReferenceSection(contributions: readonly ContextContribution[]): string | null {
  const blocks: MemoryReferenceBlock[] = [];
  const opaque: string[] = [];
  let opaqueTokens = 0;
  for (const contribution of contributions) {
    if (!contribution.sections?.length) {
      if (contribution.content) {
        opaque.push(contribution.content);
        opaqueTokens += contribution.tokens;
      }
      continue;
    }
    for (const section of contribution.sections) {
      if (!section.content) continue;
      blocks.push({
        id: section.id,
        title: section.label,
        source: "memory",
        content: section.content,
        tokens: section.tokens,
      });
    }
  }
  if (opaque.length) {
    blocks.push({
      id: "project-memory",
      title: "Prior project observations",
      source: "memory",
      content: opaque.join("\n"),
      tokens: opaqueTokens,
    });
  }
  const kept = boundedReferenceBlocks(blocks);
  if (!kept.length) return null;
  const payload = kept.map(({ id, title, source, content }) => ({ id, title, source, content }));
  return `<reference-context>\n${JSON.stringify(payload).replace(/</g, "\\u003c")}\n</reference-context>`;
}

function reportEmptyInjection(sessionId: string, query: string): void {
  if (emptyInjectionReported.has(sessionId)) return;
  emptyInjectionReported.add(sessionId);
  logger.info(
    {
      sessionId,
      contributors: listContextContributors().length,
      queryChars: query.length,
    },
    "[memory] this turn injects no memory",
  );
}


const MCP_WARMUP_BUDGET_MS = 1_500;

export async function buildNativeStepContext(
  sessionId: string,
  input: StreamTurnRequest,
  prompt: string,
  stepIndex: number,
  pendingRun?: Pick<AgentRun, "id" | "metadata"> & Partial<Pick<AgentRun, "triggerMessageId">>,
) {
  
  void ensureHostFacts();
  const session = store.getSession(sessionId);
  const flow = session.sessionMetadata?.flow;
  const flowContextPromise = flow ? import("../flow/channel-context-contributor.js").then(({ readFlowSessionMarker, loadFlowSessionContext }) => {
    const marker = readFlowSessionMarker(flow);
    return marker ? loadFlowSessionContext(sessionId, marker, stepIndex === 0, session.projectId) : undefined;
  }) : undefined;
  
  
  
  
  
  
  await waitUpTo(warmupMcpForSession(sessionId), MCP_WARMUP_BUDGET_MS);
  const currentSession = session;
  
  const gitSnapshotPromise = buildWorkspaceGitSnapshotSection({
    projectId: currentSession.projectId,
    sessionId,
  });
  const profile = profileService.getForSession(currentSession);
  const flowContext = await flowContextPromise;
  
  
  if (flowContext?.channelKind && flow && typeof flow === "object" && (flow as { channelKind?: string }).channelKind !== flowContext.channelKind) {
    store.updateSessionMetadata(sessionId, { flow: { ...flow, channelKind: flowContext.channelKind } });
  }
  const { tools, capabilities, availableToolIds } = await nativeTools(sessionId);
  assertChildToolSetNotEmpty(session, tools, () => {
    const blocked = toolRegistry
      .listForSession(sessionId, { includeGated: true })
      .map((candidate) => controlToolError(session, candidate))
      .find(Boolean);
    return blocked ?? "no tool is mounted for this session";
  });
  const messages = store.listMessages(sessionId);
  
  await syncMemoryRegistration();
  
  const runId = pendingRun?.id ?? input.executionContext?.runId ?? session.activeRunId;
  const initialRecall = runId
    ? claimRunMemoryWork(runId, stepIndex, MEMORY_INITIAL_RECALL_METADATA, pendingRun?.metadata)
    : false;
  
  const memorySettings = initialRecall ? readMemorySettings() : null;
  
  if (!pendingRun && initialRecall && runId && memorySettings?.correctionsEnabled &&
    getGlobalConfigForRuntime().memoryEnabled !== false) {
    await attributeRunPushback({
      sessionId,
      runId,
      projectId: session.projectId,
      subjectId: memorySettings.subjectId,
      prompt,
      messages,
      stepIndex,
    });
  }
  const contributionQuery = initialRecall ? buildContributionQuery(prompt, messages) : "";
  const contributions = initialRecall
    ? await collectContextContributions({
        projectId: session.projectId,
        sessionId,
        text: contributionQuery,
        focusText: prompt,
        budgetTokens: 600,
        question: "prompt",
        
        ...(memorySettings?.profilesEnabled ? { subjectId: memorySettings.subjectId } : {}),
      })
    : [];
  if (initialRecall && !contributions.length) reportEmptyInjection(sessionId, contributionQuery);
  const references = activeTurnReferences(sessionId) ?? input.referenceContext;
  const presentation = presentationDecision(sessionId);
  const selectedSkillIds = [...new Set([...session.skillIds, ...references?.skillIds ?? [],
    ...(presentation?.skillId ? [presentation.skillId] : [])])];
  
  const signedInAccounts = runAccountScopes(store, sessionId);
  const skills = skillAgentBridge.listForPrompt({ profileId: profile.id, projectId: session.projectId,
    activeSkillIds: selectedSkillIds, signedInAccounts });
  const workDir = resolveSessionWorkDir(sessionId, session.projectId);
  const projectRules = session.profileId === "git-manager" ? { text: null, entries: [], files: [] } : indexProjectRules(workDir);
  const rulesLive = projectRules.text;
  const projectBuildInstructionsSection = buildProjectBuildInstructions(workDir);
  const commandContext = toolRegistry.commandTasks.stepContext(sessionId, session.activeRunId, stepIndex);
  const contextBundle = session.contextSnapshotId
    ? store.tryGetContextBundle(session.contextSnapshotId)
    : null;
  const availableToolIdsForPrompt = tools.map(tool => tool.runtimeName);
  const browserMcpAvailable = availableToolIdsForPrompt.includes("mcp.invoke") &&
    availableToolIds.includes(browserToolId("screenshot"));
  const permissionTier = readSessionPermissionConfig(currentSession.sessionMetadata).permissionTier;
  const modePromptSection = synaxAgent.buildModePromptSection(currentSession);
  const variantPromptSection = synaxAgent.buildVariantPromptSection(currentSession);
  const loopHintsOverride = synaxAgent.isSynaxSession(currentSession) ? synaxAgent.buildEffectiveLoopHints(currentSession) : null;
  const mountedMcpIds = effectiveTurnMcpIds(sessionId);
  const mcpGuidanceSection = buildMcpPromptSection({
    availableToolIds,
    nativeCapabilities: nativeCapabilitiesEnabled(currentSession),
    servers: effectiveMcpServers().map((server) => {
      const mounted = mountedMcpIds.includes(server.id);
      const launch = mcpLaunchIdentityConfig(server, session.projectId, sessionId);
      const capability = capabilityViewForServer(
        launch,
        mounted
          ? {
              live: {
                ready: mcpClientManager.isReady(server.id, session.projectId, sessionId),
                tools: mcpClientManager.getCachedTools(server.id, session.projectId, sessionId),
              },
            }
          : undefined,
      );
      
      
      
      const warm = server.id === SERENA_MCP_ID && builtinWarmState().status === "ready";
      const prefetch = warm ? undefined : builtinPrefetchState(server.id);
      return {
        id: server.id,
        name: server.name,
        description:
          server.description?.trim() ||
          (server.transport === 'http'
            ? undefined
            : server.command.split(/[\\/]/).pop() ?? server.command),
        ...(warm
          ? { readiness: 'warm' as const }
          : prefetch
            ? {
                readiness:
                  prefetch.status === 'ready'
                    ? ('ready' as const)
                    : prefetch.status === 'pending'
                      ? ('preparing' as const)
                      : ('unavailable' as const),
              }
            : {}),
        ...(prefetch?.status === 'failed' && prefetch.error
          ? { note: prefetch.error }
          : {}),
        mountable:
          server.enabled !== false &&
          server.preparing !== true &&
          !server.unavailableReason,
        capability,
      };
    }),
    mountedIds: mountedMcpIds,
  });
  const mcpRoutingLive = buildMcpRoutingSection(availableToolIds);
  const mcpSectionLive = [mcpGuidanceSection, mcpRoutingLive].filter(Boolean).join("\n\n") || null;
  const skillsSectionLive = skills.length
    ? "Available skills. Load a skill with skill.load and its exact skillId when the when-clause matches. Inspect the load receipt before using its instructions:\n"
      + skills.map((skill) => JSON.stringify({
        id: skill.id,
        name: skill.label,
        when: (skill.description ?? "").replace(/\s+/g, " ").trim(),
      })).join("\n")
    : null;
  const workflowTool = capabilities.tools.find((tool) => tool.id === "skill.load");
  const workflowApproval = workflowTool && projectedToolApproval(currentSession.permissionRules ?? [], workflowTool);
  // The engine applies argument-based skill rules conservatively to the whole tool.
  // A default load should never add an approval to the user's selected tools.
  const workflowSkill = workflowApproval === "ask" || workflowApproval === "deny"
    ? undefined
    : resolveDefaultWorkflowSkill(skills, availableToolIdsForPrompt);
  const defaultSkillIds = workflowSkill ? [workflowSkill.id] : [];
  const playbookGuide = workflowSkill ? [
    "## pstack playbooks",
    `Use ${JSON.stringify(workflowSkill.id)} as the default engineering workflow once its skill.load succeeds. Answer greetings and simple questions directly.`,
    "Use the user's goal, constraints, and observable acceptance checks to pick a playbook from that skill. Rematch when the user starts a new task.",
    "Follow the linked playbook and load only the skills it calls for. Resolve relative files from the skill receipt's installPath.",
    "Use the session's available tools and permissions for each step. Verify the outcome against the acceptance checks and report the evidence.",
  ].join("\n") : null;
  const prefixSections = snapshotFrozenPrefixSections(store, sessionId, {
    version: FROZEN_PREFIX_SECTIONS_VERSION,
    rulesIndex: rulesLive,
    mcp: mcpSectionLive,
    skills: skillsSectionLive,
  });
  const rules = prefixSections.rulesIndex;
  const mcpGuidanceCombined = prefixSections.mcp;
  const skillsSection = prefixSections.skills;
  let retainedSkills: Record<string, string> | undefined;
  const loadedSkills = loadedSkillContext(sessionId, [...selectedSkillIds, ...defaultSkillIds], flowContext ? (loaded) => {
    retainedSkills = loaded;
  } : undefined);
  const ruleFragments = session.profileId === "git-manager"
    ? null
    : loadProjectRuleFragments(projectRules.files, projectRules.entries, { prompt });
  
  const systemPrompt = freezeSystemPrompt(store, sessionId, {
    profileId: profile.id,
    locale: input.locale ?? null,
    permissionTier,
    permissionRules: currentSession.permissionRules,
    availableToolIds: availableToolIdsForPrompt,
    sections: {
      mode: modePromptSection,
      variant: variantPromptSection,
      loopHints: (loopHintsOverride ?? profile.loopHints ?? []).join("\n") || null,
      subSession: String(Boolean(session.parentSessionId)),
      rules,
      buildInstructions: projectBuildInstructionsSection,
      mcp: mcpGuidanceCombined,
      ...(flowContext ? { flow: flowContext.instructions } : {}),
      playbookGuide,
      skills: skillsSection,
      capabilities: capabilities.prompt,
      browserMcp: browserMcpAvailable ? "mounted" : null,
      references: references?.content ?? null,
      context: JSON.stringify(projectReferenceBlocks(contextBundle)),
      presentation: presentation?.mode ?? null,
    },
  }, () => [buildLoopSystemPrompt({
    profile, context: contextBundle, browserMcpAvailable,
    availableToolIds: availableToolIdsForPrompt,
    effectivePermissionRules: currentSession.permissionRules, permissionTier,
    isSubSession: Boolean(session.parentSessionId), locale: input.locale,
    modePromptSection,
    variantPromptSection,
    loopHintsOverride,
    projectRulesSection: rules,
    projectBuildInstructionsSection,
    mcpGuidanceSection: mcpGuidanceCombined,
    skillsSection,
    selectedReferencesSection: references?.content,
    visualizationIntent: presentation?.mode === "inline_visualization",
  }), flowContext?.instructions, playbookGuide, capabilities.prompt].filter(Boolean).join("\n\n"));
  
  const gitSnapshotSection = await gitSnapshotPromise;
  const runtimeSections = [
    buildRuntimeEnvironment(sessionId, session.projectId),
    gitSnapshotSection,
    workRuntime.prompt(sessionId),
    synaxAgent.buildRuntimeStateSection(currentSession),
    loadedSkills,
    ruleFragments,
    renderInheritHintsSection(currentSession),
    renderLateMcpMountSection(sessionId),
    conversationGitContextMessage(messages, sessionId),
    subagentContextMessage(messages, sessionId),
    commandContext,
    presentation?.repairMessage,
    
    memoryReferenceSection(contributions),
  ].filter((section): section is string => Boolean(section));
  logPromptAttribution(sessionId, {
    systemPrompt,
    tools: JSON.stringify(tools),
    capabilitiesPrompt: capabilities.prompt,
    playbookGuide,
    skillsIndex: skillsSection,
    skillBodies: loadedSkills,
    rulesIndex: rules,
    ruleFragments,
    mcp: mcpGuidanceCombined,
    runtimeSections: runtimeSections.join("\n\n"),
  });
  const pendingLoads = [
    ...pendingTurnReferenceSkillLoads(sessionId, pendingRun, defaultSkillIds),
    ...pendingPresentationSkillLoads(sessionId),
    ...pendingPerfDisciplineSkillLoads(sessionId, pendingRun),
  ];
  const beforeModelTools = [...new Map(pendingLoads.map(call => [String(call.args.skillId), call])).values()]
    .map(call => ({ id: call.id, name: call.toolId, input: call.args }));
  return { systemPrompt, runtimeSections, tools, beforeModelTools, completionCheck: Boolean(presentation), flowSnapshot: flowContext?.snapshot, retainedSkills };
}
