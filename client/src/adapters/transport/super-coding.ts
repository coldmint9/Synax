import { jsonRequest } from "./jsonRequest";
import { apiRequest } from "./origin";
import type {
  SuperCommand,
  SuperCommandResult,
  SuperSnapshotResponse,
} from "../../../../packages/contracts/super-coding";

const base = (sessionId: string) =>
  `/api/agent-runtime/sessions/${encodeURIComponent(sessionId)}/super`;





export const superCodingApi = {
  getGraph: (sessionId: string) =>
    apiRequest<SuperSnapshotResponse>(base(sessionId), { silent: true }),

  sendCommand: (sessionId: string, command: SuperCommand) =>
    apiRequest<SuperCommandResult>(`${base(sessionId)}/commands`, jsonRequest("POST", command, { silent: true })),
};
