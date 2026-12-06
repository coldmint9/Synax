





import type { FlowHandoff, FlowThreadOutcome, FlowThreadResult } from "../../../../packages/contracts/flow.js";


export const FLOW_HANDOFF_CHAIN_MAX = 6;

export const FLOW_HANDOFF_BACK_MAX = 2;

export const FLOW_CONTINUATION_MAX = 5;

export const FLOW_AUTO_ACCEPT_MAX_LOAD = 3;

export const FLOW_HANDOFF_EXPIRE_MS = 10 * 60_000;

export const FLOW_EXECUTOR_CONTEXT_RATIO = 0.7;

export const FLOW_STUCK_OUTCOMES = 3;

export type FlowHandoffTarget = { capability: string } | { backTo: "previous" };


export function consecutiveOutcomes(results: ReadonlyArray<Pick<FlowThreadResult, "outcome">>, outcome: FlowThreadOutcome): number {
  let count = 0;
  for (let i = results.length - 1; i >= 0 && results[i]!.outcome === outcome; i -= 1) count += 1;
  return count;
}


export function ownerChain(firstOwner: string, handoffs: readonly FlowHandoff[]): string[] {
  return [firstOwner, ...handoffs.filter((h) => h.state === "accepted").map((h) => h.to)];
}


export function previousOwner(firstOwner: string, handoffs: readonly FlowHandoff[]): string | undefined {
  const chain = ownerChain(firstOwner, handoffs);
  return chain.length >= 2 ? chain[chain.length - 2] : undefined;
}

export type FlowHandoffGuard =
  | { ok: true }
  | { ok: false; reason: "chain_too_long" | "revisit" | "back_limit" | "self"; message: string };





export function checkHandoff(input: {
  firstOwner: string;
  currentOwner: string;
  handoffs: readonly FlowHandoff[];
  to: string;
  backTo: boolean;
}): FlowHandoffGuard {
  if (input.to === input.currentOwner) return { ok: false, reason: "self", message: "不能交给自己。" };
  const accepted = input.handoffs.filter((h) => h.state === "accepted");
  if (accepted.length >= FLOW_HANDOFF_CHAIN_MAX)
    return { ok: false, reason: "chain_too_long", message: `这件事已经转了 ${accepted.length} 次。` };
  const chain = ownerChain(input.firstOwner, input.handoffs);
  if (input.backTo) {
    const backs = input.handoffs.filter((h) => h.state === "accepted" && h.reason.startsWith(BACK_MARK)).length;
    if (backs >= FLOW_HANDOFF_BACK_MAX) return { ok: false, reason: "back_limit", message: `已经退回过 ${backs} 次。` };
    return { ok: true };
  }
  
  const lastBack = [...input.handoffs].reverse().find((h) => h.state === "accepted" && h.reason.startsWith(BACK_MARK));
  if (chain.includes(input.to) && input.to !== lastBack?.from)
    return { ok: false, reason: "revisit", message: "接手人之前已经负责过这件事。" };
  return { ok: true };
}


export const BACK_MARK = "【退回】";


export function handoffExpired(handoff: Pick<FlowHandoff, "state" | "at">, now: number): boolean {
  return handoff.state === "offered" && now - Date.parse(handoff.at) >= FLOW_HANDOFF_EXPIRE_MS;
}


export function canAutoAccept(input: { hasCapability: boolean; openThreads: number; userIntervened: boolean }): boolean {
  return input.hasCapability && input.openThreads < FLOW_AUTO_ACCEPT_MAX_LOAD && !input.userIntervened;
}

export type FlowContinuationReason = "context_full" | "stuck" | "incompatible_owner" | "fresh";


export function continuationTrigger(input: {
  contextRatio?: number | null;
  compactionFailed?: boolean;
  results: ReadonlyArray<Pick<FlowThreadResult, "outcome">>;
}): FlowContinuationReason | null {
  if (input.compactionFailed || (input.contextRatio ?? 0) > FLOW_EXECUTOR_CONTEXT_RATIO) return "context_full";
  const tail = input.results.slice(-FLOW_STUCK_OUTCOMES);
  if (tail.length === FLOW_STUCK_OUTCOMES && tail.every((r) => r.outcome === "failed" || r.outcome === "unknown")) return "stuck";
  return null;
}

export const CONTINUATION_LABEL: Record<FlowContinuationReason, string> = {
  context_full: "上下文用满",
  stuck: "连续失败",
  incompatible_owner: "新负责人的执行配置不同",
  fresh: "负责人要求换新会话",
};
