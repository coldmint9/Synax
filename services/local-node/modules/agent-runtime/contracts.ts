import type {
  AgentProfileKind,
  AgentMode,
  ThinkingMode,
  ReasoningEffort,
  AgentSessionStatus,
  ToolExecutionProgress,
  AgentRun,
  AgentRunStep,
} from "../../../../packages/contracts/agent-run.js";
export type {
  AgentProfileKind,
  AgentMode,
  ThinkingMode,
  ReasoningEffort,
  AgentSessionStatus,
  AgentRunStatus,
  AgentRunStepStatus,
  ToolExecutionProgress,
  AgentRun,
  AgentRunStep,
} from "../../../../packages/contracts/agent-run.js";
import { thinkingModeSchema, reasoningEffortSchema, sessionStatusSchema } from "../../../../packages/contracts/agent-run.js";
export {
  agentProfileKindSchema,
  agentModeSchema,
  thinkingModeSchema,
  reasoningEffortSchema,
  sessionStatusSchema,
  runStatusSchema,
  stepStatusSchema,
} from "../../../../packages/contracts/agent-run.js";

import type { ContextComposition } from "./context-composition.js";
import type { LlmRetryState } from "../../infrastructure/llm-runtime/retry-state.js";
import {
  contentPartsSchema,
  type RuntimeContentPart,
} from "./content-parts.js";
import { backendIdSchema } from "./backends/backend-contracts.js";
import * as z from "zod/v4";

export const permissionActionSchema = z.enum(["allow", "ask", "deny"]);
export type PermissionAction = z.infer<typeof permissionActionSchema>;

export const permissionOverrideGateSchema = z.enum([
  "read",
  "write",
  "delete",
  "shell",
  "task",
]);
export type PermissionOverrideGate = z.infer<
  typeof permissionOverrideGateSchema
>;


export const permissionTierSchema = z
  .enum(["boundary", "auto", "unrestricted", "readonly", "readwrite"])
  .transform((tier) => (tier === "unrestricted" ? tier : "auto"));
export type PermissionTier = z.infer<typeof permissionTierSchema>;
export type PermissionTierInput = z.input<typeof permissionTierSchema>;

export const permissionOverridesSchema = z.partialRecord(
  permissionOverrideGateSchema,
  permissionActionSchema,
);
export type PermissionOverrides = z.infer<typeof permissionOverridesSchema>;

export const permissionReplySchema = z.enum(["once", "always", "reject"]);
export type PermissionReply = z.infer<typeof permissionReplySchema>;

export const capabilityCategorySchema = z.enum([
  "read",
  "write",
  "external_execution",
  "task",
  "skill",
  "shell",
  "context",
  "review",
  "high_risk",
  "mcp",
]);
export type CapabilityCategory = z.infer<typeof capabilityCategorySchema>;

export const internalGateSchema = z.enum([
  "task",
  "skill",
  "external_path",
  "network",
  "write",
  "delete",
  "shell",
  "none",
]);
export type InternalGate = z.infer<typeof internalGateSchema>;

export const toolMutabilitySchema = z.enum(["read", "write", "task"]);
export type ToolMutability = z.infer<typeof toolMutabilitySchema>;

export const toolResumeBehaviorSchema = z.enum([
  "none",
  "wait_permission",
  "auto",
]);
export type ToolResumeBehavior = z.infer<typeof toolResumeBehaviorSchema>;

export const runtimeEventTypeSchema = z.enum([
  "session_started",
  "session_completed",
  "session_failed",
  "run_started",
  "run_resumed",
  "run_completed",
  "run_failed",
  "step_started",
  "step_completed",
  "message_delta",
  "thought_delta",
  "tool_call",
  "tool_result",
  "permission_requested",
  "interaction_requested",
  "interaction_resolved",
  "permission_resolved",
  "artifact_created",
  "progress_updated",
  "subsession_started",
  "todo_updated",
  "task_state_updated",
  "context_compaction_started",
  "context_compacted",
  "context_compaction_failed",
]);
export type RuntimeEventType = z.infer<typeof runtimeEventTypeSchema>;

export const runtimeMessageRoleSchema = z.enum([
  "system",
  "user",
  "assistant",
  "tool",
]);
export type RuntimeMessageRole = z.infer<typeof runtimeMessageRoleSchema>;

export const toolCallStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "denied",
  "cancelled",
  "blocked",
  "compacted",
]);
export type ToolCallStatus = z.infer<typeof toolCallStatusSchema>;

export const runPartKindSchema = z.enum([
  "text",
  "thought",
  "tool_call",
  "tool_result",
  "system_note",
  "error",
]);
export type AgentRunPartKind = z.infer<typeof runPartKindSchema>;

export const evidenceArtifactKindSchema = z.enum([
  "evidence",
  "decision",
  "diff_summary",
  "review_result",
  "context_signal",
  "blocker",
]);
export type EvidenceArtifactKind = z.infer<typeof evidenceArtifactKindSchema>;

export const riskLevelSchema = z.enum(["low", "medium", "high", "unknown"]);
export type RiskLevel = z.infer<typeof riskLevelSchema>;

export interface PermissionRule {
  gate: InternalGate | CapabilityCategory | "*" | "approval_mode";
  pattern: string;
  action: PermissionAction;
  reason?: string;
}

export interface ToolPolicy {
  

  allowParallelReadTools?: boolean;
  allowSubtasks?: boolean;
  

  maxParallelReadTools?: number;
}

export interface AgentProfile {
  executionHost?: "session" | "embedded";
  id: string;
  label: string;
  kind: AgentProfileKind;
  mode: AgentMode;
  description: string;
  defaultThinkingMode: ThinkingMode;
  allowedCapabilities: string[];
  permissionDefaults: PermissionRule[];
  
  maxSteps: number;
  status: "active" | "disabled";
  toolPolicy?: ToolPolicy;
  loopHints?: string[];
  allowsSubsessions?: boolean;
  doomLoopThreshold?: number;
  



  consecutiveFailureReminderThreshold?: number;
  


  toolProviderId?: string;
  



  mountAllTools?: boolean;
}

export interface AgentSession {
  id: string;
  
  runtimeRecoveryRequired?: boolean;
  projectId: string;
  parentSessionId: string | null;
  childSessionIds: string[];
  nodeId: string | null;
  profileId: string;
  status: AgentSessionStatus;
  title: string | null;
  prompt: string;
  contextSnapshotId: string | null;
  thinkingMode: ThinkingMode;
  
  reasoningEffort?: ReasoningEffort | null;
  permissionRules: PermissionRule[];
  createdAt: string;
  updatedAt: string;
  

  lastUserMessageAt?: string | null;
  completedAt: string | null;
  resultSummary: string | null;
  blockedReason: string | null;
  skillIds: string[];
  mcpServerIds: string[];
  activeRunId: string | null;
  pendingResumeToken: string | null;
  

  sessionMetadata: Record<string, unknown> | null;
}

export interface AgentRunPart {
  id: string;
  runId: string;
  stepId: string;
  sessionId: string;
  kind: AgentRunPartKind;
  sequence: number;
  content: string;
  toolCallId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface RuntimeEvent {
  id: string;
  sessionId: string;
  type: RuntimeEventType;
  timestamp: string;
  visibility: "user_visible" | "internal";
  summary: string;
  payload: Record<string, unknown>;
}

export interface AgentRuntimeMessage {
  contentParts?: RuntimeContentPart[];
  id: string;
  sessionId: string;
  runId: string | null;
  stepId: string | null;
  role: RuntimeMessageRole;
  content: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ToolCallRecord {
  execution?: ToolExecutionProgress;
  contentParts?: RuntimeContentPart[];
  id: string;
  sessionId: string;
  runId: string | null;
  stepId: string | null;
  modelToolCallId: string | null;
  toolId: string;
  category: CapabilityCategory;
  mutability: ToolMutability;
  argsHash: string;
  inputSummary: string;
  inputRef: unknown | null;
  outputSummary: string | null;
  outputRef: unknown | null;
  status: ToolCallStatus;
  permissionDecisionId: string | null;
  startedAt: string;
  endedAt: string | null;
  error: string | null;
}

export interface PermissionDecision {
  id: string;
  sessionId: string;
  runId: string | null;
  stepId: string | null;
  toolCallId: string | null;
  coarseCategory: "read" | "write" | "external_execution" | "high_risk";
  internalGate: InternalGate;
  action: PermissionAction;
  reason: string;
  patterns: string[];
  userReply: PermissionReply | null;
  createdAt: string;
  resolvedAt: string | null;
  resumeToken: string | null;
  metadata: Record<string, unknown>;
}

export interface AgentContextBlock {
  id: string;
  kind:
    | "goal"
    | "action"
    | "memory"
    | "code"
    | "diff"
    | "review"
    | "system";
  title: string;
  content: string;
  sourceType?: string;
  sourceId?: string;
}

export interface AgentCitation {
  id: string;
  path?: string;
  symbolId?: string;
  nodeId?: string;
  sourceId?: string;
}

export interface AgentContextBundle {
  id: string;
  projectId: string;
  sessionId: string | null;
  nodeId: string | null;
  profileId: string | null;
  blocks: AgentContextBlock[];
  citations: AgentCitation[];
  warnings: string[];
  createdAt: string;
}

export interface EvidenceArtifact {
  id: string;
  sessionId: string;
  kind: EvidenceArtifactKind;
  title: string;
  summary: string;
  sourceRefs: Array<{ type: string; id?: string; path?: string }>;
  risk: RiskLevel;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

export interface ThinkingSummary {
  id: string;
  sessionId: string;
  mode: ThinkingMode;
  framing: string;
  evidenceUsed: Array<{
    toolCallId?: string;
    artifactId?: string;
    path?: string;
  }>;
  decision: string;
  assumptions: string[];
  risks: string[];
  nextSteps: string[];
}





export const sessionModeRequestSchema = z.enum(["chat", "goal", "super"]);
export type SessionModeRequest = z.infer<typeof sessionModeRequestSchema>;

export const createSessionRequestSchema = z
  .object({
    backendId: backendIdSchema.optional(),
    model: z.string().min(1).max(256).optional(),
    mediaGeneration: z.object({
      providerId: z.string().min(1).max(128),
      modelId: z.string().min(1).max(256),
      capability: z.enum(["image_generation", "video_generation"]).optional(),
    }).optional(),
    workDir: z.string().min(1).max(4096).optional(),
    projectId: z.string().min(1).max(128),
    nodeId: z.string().min(1).max(256).nullable().optional(),
    profileId: z.string().min(1).max(64),
    parentSessionId: z.string().min(1).max(64).nullable().optional(),
    prompt: z.string().min(1).max(100_000),
    mode: sessionModeRequestSchema.optional(),
    thinkingMode: thinkingModeSchema.optional(),
    reasoningEffort: reasoningEffortSchema.optional(),
    skillIds: z.array(z.string().min(1).max(128)).max(20).optional(),
    mcpServerIds: z.array(z.string().min(1).max(128)).max(32).optional(),
    sessionMetadata: z.record(z.string(), z.unknown()).nullable().optional(),
    permissionTier: permissionTierSchema.optional(),
    permissionOverrides: permissionOverridesSchema.optional(),
    gitWorkspace: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("default"), rootId: z.string().min(1).max(128).optional() }),
        z.object({ kind: z.literal("new-worktree"), rootId: z.string().min(1).max(128).optional() }),
        z.object({
          kind: z.literal("worktree"),
          rootId: z.string().min(1).max(128).optional(),
          path: z.string().min(1).max(4096),
        }),
        z.object({
          kind: z.literal("branch"),
          rootId: z.string().min(1).max(128).optional(),
          branch: z.string().min(1).max(1024),
        }),
      ])
      .optional(),
  })
  .superRefine((value, context) => {
    if (value.workDir && value.gitWorkspace) {
      context.addIssue({
        code: "custom",
        path: ["gitWorkspace"],
        message: "workDir and gitWorkspace cannot be selected together.",
      });
    }
  });
type ParsedCreateSessionRequest = z.infer<typeof createSessionRequestSchema>;
export type CreateSessionRequest = Omit<
  ParsedCreateSessionRequest,
  "permissionTier"
> & { permissionTier?: PermissionTierInput };

export const listSessionsQuerySchema = z.object({
  projectId: z.string().min(1).max(128).optional(),
  nodeId: z.string().min(1).max(256).optional(),
  status: sessionStatusSchema.optional(),
  
  pinned: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),
  
  flowRole: z.enum(["member", "executor"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  includeChildren: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
});
export type ListSessionsQuery = z.infer<typeof listSessionsQuerySchema>;

export const permissionReplyRequestSchema = z.object({
  reply: permissionReplySchema,
  message: z.string().max(10_000).optional(),
});
export type PermissionReplyRequest = z.infer<
  typeof permissionReplyRequestSchema
>;

export const buildContextRequestSchema = z.object({
  nodeId: z.string().min(1).max(256).nullable().optional(),
  profileId: z.string().min(1).max(64).optional(),
  include: z
    .array(z.enum(["coord", "memory", "graph", "review"]))
    .max(10)
    .optional(),
});
export type BuildContextRequest = z.infer<typeof buildContextRequestSchema>;

export const listEventsQuerySchema = z.object({
  after: z.string().min(1).max(128).optional(),
});
export type ListEventsQuery = z.infer<typeof listEventsQuerySchema>;

export const executeToolRequestSchema = z.object({
  toolId: z.string().min(1).max(128),
  args: z.unknown().optional(),
});
export type ExecuteToolRequest = z.infer<typeof executeToolRequestSchema>;

export const clearInactiveSessionsBodySchema = z.object({
  projectId: z.string().min(1).max(128),
  
  before: z.string().datetime().optional(),
  
  after: z.string().datetime().optional(),
  
  sessionIds: z.array(z.string().min(1).max(128)).max(500).optional(),
});
export type ClearInactiveSessionsBody = z.infer<
  typeof clearInactiveSessionsBodySchema
>;

export const turnReferenceSchema = z.object({
  kind: z.enum(["skill", "mcp", "file", "subagent"]),
  id: z.string().min(1).max(1024),
  label: z.string().max(256).optional(),
});

export const streamTurnRequestSchema = z.object({
  contentParts: contentPartsSchema.optional(),
  references: z.array(turnReferenceSchema).max(20).optional(),
  message: z.string().max(100_000).optional(),
  




  messageSource: z.enum(["user", "system_injection"]).optional(),
  model: z.string().min(1).max(256).optional(),
  purpose: z.string().min(1).max(64).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().max(10_000_000).optional(),
  maxSteps: z
    .number()
    .int()
    .nonnegative()
    .describe(
      "Deprecated compatibility field. The native agent loop has no step limit.",
    )
    .optional(),
  locale: z.enum(["zh", "en"]).optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  permissionTier: permissionTierSchema.optional(),
  permissionOverrides: permissionOverridesSchema.optional(),
});
export type StreamTurnRequest = z.infer<typeof streamTurnRequestSchema> & {
  
  resumeExecution?: boolean;
  shouldYieldWorker?: () => boolean;
  
  referenceContext?: import("./turn-reference-state.js").TurnReferenceContext;
  acceptedRunId?: string;
  executionContext?: import("../../infrastructure/runtime/execution-context.js").RuntimeExecutionContext;
};

export interface ToolExecutionInput {
  
  
  onCommandStarted?: () => void;
  onProgress?: (progress: { files?: number; bytes?: number; matches?: number }) => void;
  




  onHeartbeat?: () => void;
  abortSignal?: AbortSignal;
  sessionId: string;
  runId: string | null;
  stepId: string | null;
  stepIndex?: number;
  toolCallId: string;
  toolId: string;
  category: CapabilityCategory;
  mutability: ToolMutability;
  args: unknown;
  pattern?: string;
}

export interface ToolExecutionArtifactInput {
  kind: EvidenceArtifactKind;
  title: string;
  summary: string;
  risk?: RiskLevel;
  metadata?: Record<string, unknown>;
}

export type DeliveryEffect = "changed" | "checkPassed" | "checkFailed";

export interface ToolExecutionResult {
  
  deliveryEffect?: DeliveryEffect;
  
  outcome?: "failed" | "denied" | "blocked";
  contentParts?: RuntimeContentPart[];
  suspend?: { interactionId: string };
  result: unknown;
  displaySummary: string;
  artifacts: ToolExecutionArtifactInput[];
  followUpHints?: string[];
}

export interface RegisteredTool {
  executionTimeoutMs?: number;
  
  codeModeReadOnly?: boolean;
  id: string;
  label: string;
  description: string;
  category: CapabilityCategory;
  internalGate?: InternalGate;
  mutability: ToolMutability;
  


  supportsParallel?: boolean;
  resumeBehavior: ToolResumeBehavior;
  patterns?: string[];
  progressiveDetails?: string;
  
  discoveryGroup?: string;
  inputSchema?: z.ZodTypeAny;
  outputSchema?: z.ZodTypeAny;
  getPattern?: (args: unknown) => string | undefined;
  execute: (
    input: ToolExecutionInput,
  ) => Promise<ToolExecutionResult> | ToolExecutionResult;
}

export interface ToolHookContext {
  sessionId: string;
  runId: string | null;
  stepId: string | null;
  toolCallId: string;
  toolId: string;
  args: unknown;
  result: ToolExecutionResult;
}

export interface ToolHook {
  id: string;
  toolId: string | "*";
  afterExecute: (ctx: ToolHookContext) => Promise<void> | void;
}







export interface SessionToolProvider {
  id: string;
  
  getTools(sessionId: string): RegisteredTool[];
  
  getHooks(sessionId: string): ToolHook[];
}

export interface StructuredToolCall {
  id: string;
  toolId: string;
  args: Record<string, unknown>;
  reason?: string;
}

export interface LoopModelStep {
  contentParts?: RuntimeContentPart[];
  toolCallProviderMetadata?: Record<string, Record<string, unknown>>;
  reasoningParts?: Array<{
    text: string;
    providerMetadata?: Record<string, Record<string, unknown>>;
  }>;
  thought?: string;
  message?: string;
  toolCalls: StructuredToolCall[];
  final: boolean;
  stopReason?: string | null;
  finishReason?: string | null;
  usage?: Record<string, unknown>;
  providerMetadata?: Record<string, unknown>;
  sources?: Array<{
    id: string;
    sourceType: string;
    url?: string;
    title?: string;
  }>;
  
  protocol?: {
    protocol: "openai-responses";
    responseId?: string;
    status?: string;
    output?: unknown[];
    incompleteDetails?: unknown;
    usage?: Record<string, unknown>;
  };
}

export interface LoopStepModelResult {
  step: LoopModelStep;
  model: string | null;
}

export type LoopModelStreamEvent =
  | { type: "context_composition"; composition: ContextComposition }
  | { type: "retry_status"; retry: LlmRetryState }
  | { type: "usage"; usage: Record<string, unknown> }
  | { type: "text_delta"; delta: string }
  | { type: "thought_delta"; delta: string }
  | {
      type: "context_compacted";
      originalTokens: number;
      compressedTokens: number;
      messageCount: number;
    }
  | { type: "step_complete"; step: LoopModelStep; model: string | null };

export interface CompactionConfig {
  enabled: boolean;
  threshold: number;
  preserveRecentMessages: number;
  summaryModel?: string;
  maxSummaryTokens: number;
}

export interface CompactionRecord {
  id: string;
  sessionId: string;
  runId: string | null;
  summaryText: string;
  compressedMessageCount: number;
  originalTokenCount: number;
  compressedTokenCount: number;
  createdAt: string;
}

export type { FirstTokenTiming } from "../../../../packages/runtime-protocol/first-token-timing.js";
import type { FirstTokenTiming } from "../../../../packages/runtime-protocol/first-token-timing.js";

export type AgentRunStreamChunk = AgentRunStreamPayload & {
  firstTokenTiming?: FirstTokenTiming;
  
  realtimeSequence?: number;
};

type AgentRunStreamPayload =
  | { type: "worker_yield"; runId: string }
  | { type: "execution_status"; runId: string; execution: ToolExecutionProgress }
  | { type: "input_queue_changed"; sessionId: string; queueSize: number; queueRevision: number; forceInjectItemId: string | null }
  | { type: "run_activated"; run: AgentRun }
  | { type: "run_finished"; runId: string; run?: AgentRun }
  | {
      type: "retry_status";
      runId: string;
      stepId: string;
      retry: LlmRetryState;
      event?: RuntimeEvent;
    }
  | { type: "run_started"; run: AgentRun; event?: RuntimeEvent }
  | { type: "step_started"; step: AgentRunStep; event?: RuntimeEvent }
  | {
      type: "message_delta";
      runId: string;
      stepId: string;
      delta: string;
      
      outputTokens?: number;
      coalescedCount?: number;
      event?: RuntimeEvent;
    }
  | {
      type: "thought_delta";
      runId: string;
      stepId: string;
      delta: string;
      
      thinkingTokens?: number;
      coalescedCount?: number;
      event?: RuntimeEvent;
    }
  | {
      type: "tool_call";
      runId: string;
      stepId: string;
      toolCall: ToolCallRecord;
      event?: RuntimeEvent;
    }
  | {
      type: "tool_result";
      runId: string;
      stepId: string;
      toolCall: ToolCallRecord;
      event?: RuntimeEvent;
    }
  | {
      type: "permission_requested";
      runId: string;
      stepId: string;
      permission: PermissionDecision;
      toolCall: ToolCallRecord;
      event?: RuntimeEvent;
    }
  | { type: "run_resumed"; run: AgentRun; event?: RuntimeEvent }
  | { type: "message"; message: AgentRuntimeMessage }
  | {
      type: "input_injected";
      message: AgentRuntimeMessage;
      queueItemId: string;
    }
  | { type: "event"; event: RuntimeEvent }
  | {
      type: "run_completed";
      run: AgentRun;
      message?: AgentRuntimeMessage;
      event?: RuntimeEvent;
    }
  | {
      type: "context_compacted";
      runId: string;
      stepId: string;
      originalTokens: number;
      compressedTokens: number;
      messageCount: number;
      event?: RuntimeEvent;
    }
  | { type: "run_failed"; run: AgentRun; error: string; event?: RuntimeEvent }
  | { type: "done"; sessionId: string; runId: string };
