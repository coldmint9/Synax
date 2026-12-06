



export interface FlowMemberTurnLimits {
  maxSteps: number;
  maxSeconds: number;
  readCalls: number;
}


export const FLOW_MEMBER_CLOSING_PREFIXES = ["flow.post", "thread.", "peer."] as const;

export function isClosingTool(toolId: string): boolean {
  return FLOW_MEMBER_CLOSING_PREFIXES.some((prefix) => toolId.startsWith(prefix));
}

export const FLOW_MEMBER_TURN_OVER = "本轮该收尾：回复（flow.post）、开事项（thread.start）或问同事（peer.ask）。";






export function memberToolRefusal(input: {
  toolId: string;
  steps: number;
  readCalls: number;
  elapsedMs: number;
  limits?: Partial<FlowMemberTurnLimits>;
}): string | null {
  if (isClosingTool(input.toolId) || !input.limits) return null;
  const { maxSteps, maxSeconds, readCalls } = input.limits;
  if ((maxSteps !== undefined && input.steps >= maxSteps)
    || (maxSeconds !== undefined && input.elapsedMs >= maxSeconds * 1000)
    || (readCalls !== undefined && input.readCalls >= readCalls))
    return FLOW_MEMBER_TURN_OVER;
  return null;
}






export const FLOW_MEMBER_ROTATE_CONTEXT_RATIO = 0.5;
export const FLOW_MEMBER_ROTATE_MAX_TOKENS = 128_000;
export const FLOW_MEMBER_ROTATE_TURNS = 40;





export type FlowMemberRotation = "context" | "turns" | "config" | "workspace" | "cleared" | null;


export function memberContextCap(limit: number | null): number {
  return limit && limit > 0 ? Math.min(limit * FLOW_MEMBER_ROTATE_CONTEXT_RATIO, FLOW_MEMBER_ROTATE_MAX_TOKENS) : FLOW_MEMBER_ROTATE_MAX_TOKENS;
}

export function memberSessionRotation(input: {
  
  contextUsage?: { total: number; limit: number | null } | null;
  
  contextRatio?: number | null;
  turns: number;
  
  sessionFingerprint?: string;
  currentFingerprint: string;
}): FlowMemberRotation {
  if (input.sessionFingerprint !== undefined && input.sessionFingerprint !== input.currentFingerprint) return "config";
  const usage = input.contextUsage;
  if (usage) {
    if (usage.total > memberContextCap(usage.limit)) return "context";
  } else if ((input.contextRatio ?? 0) > FLOW_MEMBER_ROTATE_CONTEXT_RATIO) return "context";
  if (input.turns >= FLOW_MEMBER_ROTATE_TURNS) return "turns";
  return null;
}


export const FLOW_EXECUTOR_REMOVED_PREFIXES: readonly string[] = ["human.ask", "plan.", "flow.post", "flow.message.read", "peer.", "thread."];
