





import { AgentRuntimeError } from "../agent-runtime/runtime-errors.js";
import { SecretError, type SecretErrorCode } from "../agent-runtime/secrets/index.js";

export type TerminalUseErrorCode =
  | "SESSION_NOT_FOUND"
  | "SESSION_UNCONFIRMED"
  | "SESSION_ENDED"
  | "LEASE_HELD_BY_HUMAN"
  | "LEASE_HELD_BY_AGENT"
  | "APPROVAL_REQUIRED"
  | "SECRET_REQUIRED"
  
  | "SECRET_UNKNOWN"
  
  | "SECRET_FOREIGN"
  
  | "SECRET_EXPIRED"
  | "SECRET_FORM_UNKNOWN"
  
  | "SECRET_FORM_EXPIRED"
  | "SECRET_DECRYPT_FAILED"
  
  | "PLAINTEXT_REJECTED"
  | "PROFILES_UNAVAILABLE"
  | "CAPACITY"
  | "EXECUTION_SUPERSEDED"
  | "TRANSPORT_UNSUPPORTED"
  | "INVALID_INPUT"
  | "CALLER_MISMATCH"
  | "MCP_SESSION_REQUIRED"
  | "WORKSPACE_UNAVAILABLE"
  | "TERMINAL_USE_ERROR";

export type TerminalUseErrorStatus = 400 | 403 | 404 | 409 | 410 | 428 | 429 | 500 | 501 | 503;

const STATUS: Record<TerminalUseErrorCode, TerminalUseErrorStatus> = {
  SESSION_NOT_FOUND: 404,
  SESSION_UNCONFIRMED: 409,
  SESSION_ENDED: 409,
  LEASE_HELD_BY_HUMAN: 409,
  LEASE_HELD_BY_AGENT: 409,
  APPROVAL_REQUIRED: 403,
  SECRET_REQUIRED: 428,
  SECRET_UNKNOWN: 404,
  SECRET_FOREIGN: 403,
  SECRET_EXPIRED: 410,
  SECRET_FORM_UNKNOWN: 404,
  SECRET_FORM_EXPIRED: 410,
  SECRET_DECRYPT_FAILED: 400,
  PLAINTEXT_REJECTED: 400,
  PROFILES_UNAVAILABLE: 503,
  CAPACITY: 429,
  EXECUTION_SUPERSEDED: 409,
  TRANSPORT_UNSUPPORTED: 501,
  INVALID_INPUT: 400,
  CALLER_MISMATCH: 403,
  MCP_SESSION_REQUIRED: 403,
  WORKSPACE_UNAVAILABLE: 409,
  TERMINAL_USE_ERROR: 500,
};

export class TerminalUseError extends Error {
  readonly code: TerminalUseErrorCode;
  readonly status: TerminalUseErrorStatus;
  readonly details?: unknown;

  constructor(
    code: TerminalUseErrorCode,
    message: string,
    status: TerminalUseErrorStatus = STATUS[code],
    details?: unknown,
  ) {
    super(message);
    this.name = "TerminalUseError";
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

export function isTerminalUseError(error: unknown): error is TerminalUseError {
  return error instanceof TerminalUseError;
}

export function invalidInput(message: string, details?: unknown): TerminalUseError {
  return new TerminalUseError("INVALID_INPUT", message, 400, details);
}





const SECRET_CODES: Record<SecretErrorCode, TerminalUseErrorCode> = {
  INVALID_INPUT: "INVALID_INPUT",
  SECRET_UNKNOWN: "SECRET_UNKNOWN",
  SECRET_FOREIGN: "SECRET_FOREIGN",
  SECRET_EXPIRED: "SECRET_EXPIRED",
  SECRET_REQUIRED: "SECRET_REQUIRED",
  SECRET_FORM_UNKNOWN: "SECRET_FORM_UNKNOWN",
  SECRET_FORM_EXPIRED: "SECRET_FORM_EXPIRED",
  SECRET_DECRYPT_FAILED: "SECRET_DECRYPT_FAILED",
  PLAINTEXT_REJECTED: "PLAINTEXT_REJECTED",
};


export function toTerminalUseError(error: unknown): TerminalUseError {
  if (error instanceof TerminalUseError) return error;
  
  if (error instanceof SecretError) {
    const code = SECRET_CODES[error.code] ?? "TERMINAL_USE_ERROR";
    return new TerminalUseError(code, error.message, STATUS[code]);
  }
  if (error instanceof AgentRuntimeError) {
    switch (error.code) {
      case "LEASE_HELD_BY_HUMAN":
        return new TerminalUseError("LEASE_HELD_BY_HUMAN", error.message, 409);
      case "EXECUTION_SUPERSEDED":
        return new TerminalUseError("EXECUTION_SUPERSEDED", error.message, 409);
      case "WORKSPACE_UNAVAILABLE":
        return new TerminalUseError("WORKSPACE_UNAVAILABLE", error.message, 409);
    }
    if (error.status === 429) return new TerminalUseError("CAPACITY", error.message, 429);
    if (error.status === 404) return new TerminalUseError("SESSION_NOT_FOUND", error.message, 404);
    if (error.status === 400) return new TerminalUseError("INVALID_INPUT", error.message, 400);
    if (error.status === 409)
      return new TerminalUseError("TERMINAL_USE_ERROR", error.message, 409);
    return new TerminalUseError("TERMINAL_USE_ERROR", error.message, 500);
  }
  if (error instanceof Error) return new TerminalUseError("TERMINAL_USE_ERROR", error.message, 500);
  return new TerminalUseError("TERMINAL_USE_ERROR", String(error), 500);
}
