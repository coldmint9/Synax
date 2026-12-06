import type { LeaseOwner, TerminalTransport } from "../../../../packages/contracts/terminal-session";





export interface TerminalPendingSecretModel {
  formId: string;
  alg: string;
  publicKeySpkiB64: string;
  expiresAt: string;
  label?: string;
  masked: string;
}


export interface TerminalUseModel {
  projectId: string;
  
  sessionId: string;
  
  terminalId: string;
  title: string;
  subtitle: string;
  transport: TerminalTransport;
  
  state: string;
  leaseOwner: LeaseOwner;
  lastCommand?: { command: string; exitCode: number | null; durationMs: number };
  pendingKind?: "credential" | "prompt" | null;
  
  pendingSecret?: TerminalPendingSecretModel;
}

export const TERMINAL_TRANSPORT_LABEL: Record<TerminalTransport, { zh: string; en: string }> = {
  "local-shell": { zh: "本地 shell", en: "Local shell" },
  ssh: { zh: "SSH", en: "SSH" },
  container: { zh: "容器", en: "Container" },
  program: { zh: "程序", en: "Program" },
  wsl: { zh: "WSL", en: "WSL" },
  service: { zh: "服务", en: "Service" },
};


export const TERMINAL_STATE_LABEL: Record<string, { zh: string; en: string }> = {
  starting: { zh: "启动中", en: "Starting" },
  live: { zh: "运行中", en: "Live" },
  idle: { zh: "等待输入", en: "Waiting" },
  exited: { zh: "已结束", en: "Exited" },
  unconfirmed: { zh: "只读历史", en: "Read-only history" },
};

export const TERMINAL_LEASE_LABEL: Record<LeaseOwner, { zh: string; en: string }> = {
  human: { zh: "你正在驱动", en: "You are driving" },
  agent: { zh: "Agent 正在驱动", en: "Agent driving" },
  none: { zh: "无人驱动", en: "No driver" },
};

const UNKNOWN_STATE = { zh: "状态未知", en: "Unknown state" };

export function terminalStateLabel(state: string, zh: boolean): string {
  const label = TERMINAL_STATE_LABEL[state] ?? UNKNOWN_STATE;
  return zh ? label.zh : label.en;
}

export function terminalLeaseLabel(owner: LeaseOwner, zh: boolean): string {
  const label = TERMINAL_LEASE_LABEL[owner] ?? TERMINAL_LEASE_LABEL.none;
  return zh ? label.zh : label.en;
}

export function terminalTransportLabel(transport: TerminalTransport, zh: boolean): string {
  const label = TERMINAL_TRANSPORT_LABEL[transport] ?? { zh: transport, en: transport };
  return zh ? label.zh : label.en;
}
