export type SessionQueryErrorCode =
  | 'SESSION_NOT_FOUND'
  | 'RUNTIME_UNAVAILABLE';





export class SessionQueryError extends Error {
  constructor(
    readonly code: SessionQueryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SessionQueryError';
  }
}
