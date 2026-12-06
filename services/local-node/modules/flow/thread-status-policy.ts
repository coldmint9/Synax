




import type { FlowThreadStatus } from "../../../../packages/contracts/flow.js";






export type FlowSessionState =
  | "stopping"
  | "queued"
  | "running"
  | "waiting_permission"
  | "waiting_input"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "idle"
  | null;

export interface FlowThreadStatusInput {
  
  blocked: boolean;
  session: FlowSessionState;
  
  inflight: boolean;
  
  hasPending: boolean;
  
  gateFull: boolean;
}









export function deriveThreadStatus(input: FlowThreadStatusInput): FlowThreadStatus {
  if (input.blocked) return "blocked";
  switch (input.session) {
    case "failed":
      return "failed";
    case "waiting_permission":
    case "waiting_input":
      return "waiting";
    case "paused":
      return "paused";
    case "cancelled":
    case "interrupted":
      return "stopped";
    case "queued":
    case "running":
    case "stopping":
      return "running";
    default:
      break;
  }
  if (input.inflight) return "running";
  if (input.hasPending) return input.gateFull ? "queued" : "running";
  return "completed";
}


export function isSettledThreadStatus(status: FlowThreadStatus): boolean {
  return status === "completed" || status === "failed" || status === "stopped";
}
