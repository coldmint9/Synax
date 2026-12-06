import { jsonRequest } from "./jsonRequest";
import type {
  LeaseOwner,
  TerminalSessionState,
  TerminalSessionView,
  TerminalTransport,
} from "../../../../packages/contracts/terminal-session";
import { apiRequest } from "./origin";


export interface TerminalUseListItem {
  sessionId: string;
  terminalId: string;
  ownerSessionId: string | null;
  title: string;
  transport: TerminalTransport;
  state: TerminalSessionState;
  leaseOwner: LeaseOwner;
  idleMs: number;
}

export interface TerminalUseReadResult {
  lines: string[];
  cursor: number;
  state: TerminalSessionState;
  idleMs: number;
  truncated: boolean;
  reset?: boolean;
}

export interface TerminalUseLeaseResult {
  ok: boolean;
  leaseOwner: LeaseOwner;
}


export interface TerminalUseSlotHandle {
  slotId: string;
  masked: string;
  label: string;
  expiresAt: string;
}


export interface TerminalUseSealedSecret {
  formId: string;
  ivB64: string;
  ctB64: string;
  clientPublicKeyB64: string;
}

const base = "/api/terminal-use/sessions";
const sessionPath = (sessionId: string) => `${base}/${encodeURIComponent(sessionId)}`;






export const terminalUseApi = {
  list: (projectId: string) =>
    apiRequest<{ sessions: TerminalUseListItem[] }>(
      `${base}?projectId=${encodeURIComponent(projectId)}`,
    ),
  get: (projectId: string, sessionId: string) =>
    apiRequest<TerminalSessionView>(
      `${sessionPath(sessionId)}?projectId=${encodeURIComponent(projectId)}`,
    ),
  read: (
    projectId: string,
    sessionId: string,
    input: { cursor?: number; limit?: number } = {},
  ) =>
    apiRequest<TerminalUseReadResult>(`${sessionPath(sessionId)}/read`, jsonRequest("POST", { projectId, ...input })),
  
  lease: (projectId: string, sessionId: string, action: "take" | "release") =>
    apiRequest<TerminalUseLeaseResult>(`${sessionPath(sessionId)}/lease`, jsonRequest("POST", { projectId, action })),
  
  answerSecret: (projectId: string, sessionId: string, sealed: TerminalUseSealedSecret) =>
    apiRequest<TerminalUseSlotHandle>(`${sessionPath(sessionId)}/secret/answer`, jsonRequest("POST", { projectId, ...sealed })),
};
