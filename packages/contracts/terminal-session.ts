export type TerminalTransport = "local-shell" | "program" | "container" | "wsl" | "ssh" | "service";
export type TerminalDrivability = "structured" | "interactive" | "oneshot";
export type LeaseOwner = "agent" | "human" | "none";

export interface TerminalCapabilities {
  tty: boolean;
  resize: boolean;
  
  sentinel: boolean;
  
  promptHints: string[];
  
  secretSinks: Array<"stdin" | "env" | "argv" | "tempfile">;
  
  multiplex: boolean;
}

export type TerminalSessionState =
  | "starting" | "live" | "idle" | "exited" | "unconfirmed";


export type TerminalPendingKind = "credential" | "prompt";






export interface TerminalPendingSecret {
  
  formId: string;
  
  alg: string;
  
  publicKeySpkiB64: string;
  
  expiresAt: string;
  
  label: string;
  
  masked: string;
  
  kind: TerminalPendingKind;
}

export interface TerminalSessionView {
  sessionId: string;
  projectId: string;
  rootId: string;
  ownerSessionId: string | null;
  transport: TerminalTransport;
  drivability: TerminalDrivability;
  title: string;              
  subtitle: string;           
  terminalId: string;         
  state: TerminalSessionState;
  leaseOwner: LeaseOwner;
  cursor: number;             
  idleMs: number;
  capabilities: TerminalCapabilities;
  hostKeyFingerprint?: string; 
  lastCommand?: { command: string; exitCode: number | null; durationMs: number };
  pendingPrompt?: string;      
  
  pendingKind?: TerminalPendingKind | null;
  
  pendingSecret?: TerminalPendingSecret;
  createdAt: string;
  endedAt?: string;
}

export interface SecretSlotHandle {
  slotId: string;             
  masked: "••••";
  label: string;              
  expiresAt: string;          
}

export const SECRET_PLACEHOLDER = /\{\{secret:(slot_[a-z0-9]{8})\}\}/g;
