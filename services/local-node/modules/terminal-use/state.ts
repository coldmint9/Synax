import type { LeaseOwner, TerminalSessionState } from "../../../../packages/contracts/terminal-session.js";


export const IDLE_THRESHOLD_MS = 800;

export interface TerminalStateInput {
  
  recordState: string;
  
  sequence: number;
  idleMs: number;
}





export function deriveSessionState(input: TerminalStateInput): TerminalSessionState {
  if (input.recordState === "unconfirmed") return "unconfirmed";
  if (input.recordState !== "active") return "exited";
  if (input.sequence === 0) return "starting";
  return input.idleMs >= IDLE_THRESHOLD_MS ? "idle" : "live";
}


export function leaseOwnerOf(lease: { owner: LeaseOwner } | null | undefined): LeaseOwner {
  return lease?.owner ?? "none";
}
