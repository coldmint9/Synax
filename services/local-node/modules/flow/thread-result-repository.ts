







import { flowResultSupportsCompletion, type FlowThreadOutcome, type FlowThreadResult } from "../../../../packages/contracts/flow.js";
import type { FlowThreadRepository } from "./thread-repository.js";

export const resultKey = (threadId: string, runId: string) => `result:${threadId}:${runId}`;
export const resultPrefix = (threadId: string) => `result:${threadId}:`;

export const FLOW_RESULT_CONCLUSION_MAX = 400;
export const FLOW_RESULT_OUTPUT_TAIL_MAX = 800;

export interface FlowResultInput {
  outcome: Exclude<FlowThreadOutcome, "unknown">;
  conclusion: string;
  changes?: Array<{ path: string; summary: string }>;
  checks?: FlowThreadResult["checks"];
  risks?: string[];
  questions?: string[];
}


export function normalizeResult(
  input: FlowResultInput,
  ids: { threadId: string; runId: string; sessionId: string; at: string },
): FlowThreadResult {
  const reported = input.checks ?? [];
  const visible = new Map<string, FlowThreadResult["checks"][number]>();
  for (const check of reported) {
    const previous = visible.get(check.id);
    if (!previous || (previous.status !== "failed" && check.status !== "passed")) visible.set(check.id, check);
  }
  const checks = [...visible.values()].slice(0, 50).map((c) => ({
    id: c.id.slice(0, 64),
    command: c.command.slice(0, 400),
    status: c.status,
    ...(c.outputTail ? { outputTail: c.outputTail.slice(-FLOW_RESULT_OUTPUT_TAIL_MAX) } : {}),
  }));
  const outcome: FlowThreadOutcome = input.outcome;
  return {
    ...ids,
    outcome,
    conclusion: input.conclusion.trim().slice(0, FLOW_RESULT_CONCLUSION_MAX),
    changes: (input.changes ?? []).slice(0, 50).map((c) => ({ path: c.path.slice(0, 400), summary: c.summary.slice(0, 200) })),
    checks,
    risks: (input.risks ?? []).slice(0, 10).map((r) => r.slice(0, 300)),
    questions: (input.questions ?? []).slice(0, 10).map((q) => q.slice(0, 300)),
    requiredChecks: [],
  };
}

export function settledResult(result: FlowThreadResult, runStatus: string): FlowThreadResult {
  if (runStatus === "failed" && result.outcome !== "failed") {
    const conclusion = result.outcome === "unknown"
      ? "执行会话这一轮失败了，没有交付结果。"
      : "执行会话在交付结果后失败，完成状态未确认。";
    return { ...result, outcome: "failed", conclusion };
  }
  return result.outcome === "done" && !flowResultSupportsCompletion(result) ? { ...result, outcome: "partial" } : result;
}

export function unknownResult(ids: { threadId: string; runId: string; sessionId: string; at: string }): FlowThreadResult {
  return { ...ids, outcome: "unknown", conclusion: "执行会话这一轮没有交付结构化结果。", changes: [], checks: [], risks: [], questions: [] };
}







export function runSettledResult(ids: {
  threadId: string;
  runId: string;
  sessionId: string;
  at: string;
  status: string;
}): FlowThreadResult {
  const outcome: FlowThreadOutcome = ids.status === "completed" ? "done" : ids.status === "failed" ? "failed" : "partial";
  return {
    threadId: ids.threadId,
    runId: ids.runId,
    sessionId: ids.sessionId,
    at: ids.at,
    outcome,
    conclusion: "",
    changes: [],
    checks: [],
    risks: [],
    questions: [],
    requiredChecks: [],
  };
}

export class FlowThreadResultRepository {
  constructor(private readonly repo: FlowThreadRepository) {}

  async put(channelId: string, result: FlowThreadResult): Promise<FlowThreadResult> {
    await this.repo.mutate<FlowThreadResult>(channelId, resultKey(result.threadId, result.runId), (current) => {
      if (current && current.outcome !== "unknown" && result.outcome === "unknown") return undefined;
      return JSON.stringify(current) === JSON.stringify(result) ? undefined : result;
    });
    return (await this.get(channelId, result.threadId, result.runId)) ?? result;
  }

  get(channelId: string, threadId: string, runId: string): Promise<FlowThreadResult | null> {
    return this.repo.read<FlowThreadResult>(channelId, resultKey(threadId, runId));
  }

  
  async list(channelId: string, threadId: string): Promise<FlowThreadResult[]> {
    const records = await this.repo.ledger.listMeta<FlowThreadResult>(channelId, resultPrefix(threadId));
    return records.map((r) => r.value).sort((a, b) => a.at.localeCompare(b.at));
  }

  async latest(channelId: string, threadId: string): Promise<FlowThreadResult | null> {
    return (await this.list(channelId, threadId)).at(-1) ?? null;
  }
}
