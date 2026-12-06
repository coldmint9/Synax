import type { AgentSessionStatus } from "./agent-run.js";

export interface ContextComposition {
  version?: 2;
  tools: number;
  mcp: number;
  skills: number;
  messages: number;
  system?: number;
  usage?: { tools: number; mcp: number; skills: number };
  total: number;
  measuredAt: string;
}

export interface AnalyticsModelUsage {
  steps: number;
  input: number;
  output: number;
  total: number;
}

export interface AnalyticsUsage {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  requests: number;
  recorded: number;
  missing: number;
  matchedCache?: { input: number; read: number; requests: number };
}

export interface ProjectAnalyticsGroup {
  sessionGroup: string | null;
  sessions: number;
  activeSessions: number;
  steps: number;
  completedRuns: number;
  toolCalls: number;
  userInputs: number;
  durationMs: number;
  tokens: { input: number; output: number; total: number };
}

export interface SessionAnalytics<Version extends number> {
  version: Version;
  updatedAt: string;
  steps: number;
  completedRuns: number;
  completedRunSteps: number;
  toolCalls: number;
  toolCounts: Record<string, number>;
  usage: AnalyticsUsage;
  models: Record<string, AnalyticsModelUsage>;
  durationMs: number;
  userInputCount: number;
  lastUserInputId: string | null;
  lastStepId: string | null;
  lastCompletedRunId: string | null;
}

export interface ProjectAnalyticsSession<Analytics, Composition> {
  id: string;
  projectId: string;
  parentSessionId: string | null;
  sessionGroup: string | null;
  title: string;
  status: AgentSessionStatus | "idle";
  flowEpoch?: number;
  createdAt: string;
  completedAt: string | null;
  durationMs: number;
  userInputCount: number;
  updatedAt: string;
  model: string | null;
  context: {
    total: number;
    limit: number | null;
    percent: number | null;
    composition: Composition;
    measuredAt: string;
  } | null;
  analytics: Analytics | null;
}

export interface ProjectAnalyticsTotals {
  sessions: number;
  activeSessions: number;
  archivedSessions?: number;
  deletedSessions?: number;
  steps: number;
  completedRuns: number;
  toolCalls: number;
  userInputs: number;
  durationMs: number;
  tokens: { input: number; output: number; total: number };
  cache: {
    inputTokens: number;
    cacheReadTokens: number;
    ratio: number | null;
    recorded: number;
    requests: number;
  };
  context: {
    totalTokens: number;
    windowTokens: number;
    percent: number | null;
    measuredSessions: number;
  };
  composition: {
    messages: number;
    tools: number;
    mcp: number;
    skills: number;
    system: number;
    total: number;
  };
}

export interface WorkspaceAnalytics<SessionTotals, Model> {
  projectId: string;
  totals: SessionTotals;
  models: Model[];
  tools: Array<{ toolId: string; calls: number }>;
  groups: ProjectAnalyticsGroup[];
}
export interface AnalyticsSnapshot<Session> {
  generatedAt: string;
  pendingBackfill: number;
  sessions: Session[];
}
