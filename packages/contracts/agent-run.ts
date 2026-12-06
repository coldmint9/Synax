import * as z from "zod/v4";

export const agentProfileKindSchema = z.enum([
  "planner",
  "executor",
  "reviewer",
  "explorer",
]);

export type AgentProfileKind = z.infer<typeof agentProfileKindSchema>;

export const agentModeSchema = z.enum(["primary", "subagent"]);

export type AgentMode = z.infer<typeof agentModeSchema>;

export const thinkingModeSchema = z.enum(["fast", "standard", "deep"]);

export type ThinkingMode = z.infer<typeof thinkingModeSchema>;

export const reasoningEffortSchema = z.enum([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export const sessionStatusSchema = z.enum([
  "stopping",
  "queued",
  "running",
  "waiting_permission",
  "waiting_input",
  "paused",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

export type AgentSessionStatus = z.infer<typeof sessionStatusSchema>;

export const runStatusSchema = z.enum([
  "queued",
  "running",
  "waiting_permission",
  "waiting_input",
  "blocked",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

export type AgentRunStatus = z.infer<typeof runStatusSchema>;

export const stepStatusSchema = runStatusSchema.exclude(["queued"]);

export type AgentRunStepStatus = z.infer<typeof stepStatusSchema>;

export interface ToolExecutionProgress {
  phase: "queued_resources" | "executing_tool" | "cancelling" | "waiting_model" | "generating";
  resource?: string;
  queuedAt?: string;
  startedAt?: string;
  deadline?: string;
  lastProgressAt?: string;
  queueWaitMs?: number;
  files?: number;
  bytes?: number;
  matches?: number;
}

export interface AgentRun {
  execution?: ToolExecutionProgress;
  id: string;
  sessionId: string;
  status: AgentRunStatus;
  startedAt: string;
  completedAt: string | null;
  triggerMessageId: string | null;
  currentStep: number;
  stopReason: string | null;
  model: string | null;
  metadata: Record<string, unknown>;
}

export interface AgentRunStep {
  id: string;
  runId: string;
  sessionId: string;
  index: number;
  status: AgentRunStepStatus;
  model: string | null;
  startedAt: string;
  completedAt: string | null;
  finishReason: string | null;
  metadata: Record<string, unknown>;
}
