










import { readFile } from "node:fs/promises";
import path from "node:path";
import { DATA_ROOT } from "../../infrastructure/runtime/env.js";
import { HOST_ORIGIN_ENV, normalizeHostOrigin, readPublishedHostOrigin } from "../../infrastructure/runtime/host-origin.js";
import type { FlowSealedSecret } from "../../../../packages/contracts/flow.js";


const SESSION_HEADER = "X-Synax-MCP-Session";


const HOST_TIMEOUT_MS = 15_000;

export const leasePath = (terminalSessionId: string) =>
  `/api/terminal-use/sessions/${encodeURIComponent(terminalSessionId)}/lease`;
export const secretAnswerPath = (terminalSessionId: string) =>
  `/api/terminal-use/sessions/${encodeURIComponent(terminalSessionId)}/secret/answer`;


export class FlowTerminalHostError extends Error {
  constructor(
    message: string,
    readonly code: "UNAVAILABLE" | "NOT_FOUND" | "VALIDATION" | "FAILED",
  ) {
    super(message);
    this.name = "FlowTerminalHostError";
  }
}





export interface FlowTerminalHostPort {
  
  lease(terminalSessionId: string, action: "take" | "release", callerSessionId: string): Promise<void>;
  
  answerSecret(terminalSessionId: string, secret: FlowSealedSecret, callerSessionId: string): Promise<void>;
}

function hostOrigin(): string {
  const origin = normalizeHostOrigin(process.env[HOST_ORIGIN_ENV]) ?? readPublishedHostOrigin(DATA_ROOT);
  if (!origin) throw new FlowTerminalHostError("The interactive terminal host is not available.", "UNAVAILABLE");
  return origin;
}

async function hostToken(): Promise<string> {
  try {
    const token = (await readFile(path.join(DATA_ROOT, "runtime-access-token"), "utf8")).trim();
    if (token) return token;
  } catch {
    
  }
  throw new FlowTerminalHostError("The local service credential is unavailable.", "UNAVAILABLE");
}

function codeOf(value: unknown): FlowTerminalHostError["code"] {
  if (value === "NOT_FOUND") return "NOT_FOUND";
  if (value === "INVALID_INPUT" || value === "VALIDATION" || value === "VALIDATION_ERROR") return "VALIDATION";
  return "FAILED";
}





async function postToTerminalUse(
  routePath: string,
  body: Record<string, unknown>,
  callerSessionId: string,
): Promise<void> {
  const origin = hostOrigin();
  const token = await hostToken();
  let response: Response;
  try {
    response = await fetch(`${origin}${routePath}`, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${token}`,
        [SESSION_HEADER]: callerSessionId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HOST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new FlowTerminalHostError(
      error instanceof Error && error.message ? error.message : "The terminal host did not answer.",
      "UNAVAILABLE",
    );
  }
  const payload = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
  if (response.ok) return;
  throw new FlowTerminalHostError(payload?.error ?? "The terminal host refused the action.", codeOf(payload?.code));
}


export function createTerminalHostClient(): FlowTerminalHostPort {
  return {
    async lease(terminalSessionId, action, callerSessionId) {
      await postToTerminalUse(leasePath(terminalSessionId), { action }, callerSessionId);
    },
    async answerSecret(terminalSessionId, secret, callerSessionId) {
      await postToTerminalUse(
        secretAnswerPath(terminalSessionId),
        { formId: secret.formId, ivB64: secret.ivB64, ctB64: secret.ctB64 },
        callerSessionId,
      );
    },
  };
}
