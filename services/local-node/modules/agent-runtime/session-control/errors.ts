




export type SessionControlErrorCode =
  | 'SESSION_NOT_FOUND'
  | 'RUN_NOT_FOUND'
  | 'RUNTIME_UNAVAILABLE'
  | 'ACTOR_NOT_ROOT'
  | 'SELF_TARGET'
  | 'TARGET_NOT_ROOT'
  | 'TARGET_ARCHIVED'
  | 'TARGET_NOT_ARCHIVED'
  | 'TARGET_STOPPED'
  | 'TARGET_NOT_RUNNING'
  | 'CREATE_REJECTED';

export class SessionControlError extends Error {
  constructor(
    readonly code: SessionControlErrorCode,
    message: string,
    readonly outcome: 'blocked' | 'failed' = 'blocked',
  ) {
    super(message);
    this.name = 'SessionControlError';
  }
}
