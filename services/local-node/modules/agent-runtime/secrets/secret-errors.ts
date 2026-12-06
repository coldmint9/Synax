






import { AgentRuntimeError } from "../runtime-errors.js";

export type SecretErrorCode =
  | "INVALID_INPUT"
  
  | "SECRET_UNKNOWN"
  
  | "SECRET_FOREIGN"
  
  | "SECRET_EXPIRED"
  
  | "SECRET_REQUIRED"
  
  | "SECRET_FORM_UNKNOWN"
  
  | "SECRET_FORM_EXPIRED"
  
  | "SECRET_DECRYPT_FAILED"
  
  | "PLAINTEXT_REJECTED";

const SECRET_ERROR_STATUS: Record<SecretErrorCode, number> = {
  INVALID_INPUT: 400,
  SECRET_UNKNOWN: 404,
  SECRET_FOREIGN: 403,
  SECRET_EXPIRED: 428,
  SECRET_REQUIRED: 428,
  SECRET_FORM_UNKNOWN: 404,
  SECRET_FORM_EXPIRED: 428,
  SECRET_DECRYPT_FAILED: 400,
  PLAINTEXT_REJECTED: 400,
};

export class SecretError extends AgentRuntimeError {
  declare readonly code: SecretErrorCode;

  constructor(
    code: SecretErrorCode,
    message: string,
    status: number = SECRET_ERROR_STATUS[code],
  ) {
    super(message, code, status);
    this.name = "SecretError";
  }
}

export function isSecretError(error: unknown): error is SecretError {
  return error instanceof SecretError;
}
