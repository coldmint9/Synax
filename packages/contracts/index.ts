export type {
  AgentCapabilityRequest,
  AgentCapabilityRisk,
  AgentNodeIdentity,
  AgentNodeKind,
  AgentTaskEvent,
  AgentTaskRequest,
} from "../agent-protocol/index.js";

export type {
  CapabilityDecision,
  CapabilityPolicy,
} from "../capabilities/index.js";

export type {
  LeaseOwner,
  SecretSlotHandle,
  TerminalCapabilities,
  TerminalDrivability,
  TerminalSessionState,
  TerminalSessionView,
  TerminalTransport,
} from "./terminal-session.js";
export { SECRET_PLACEHOLDER } from "./terminal-session.js";
