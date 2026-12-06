import type { AgentRuntimeMessage, AgentSession } from '../contracts.js';
import { AgentProjectionUnavailableError } from '../runtime-errors.js';
import { runtimeHistory } from '../sidecar/runtime-history.js';
import { runtimeSessionControl } from '../sidecar/runtime-session-control.js';
import {
  RuntimeSidecarError,
  RuntimeSidecarTransportError,
} from '../sidecar/sidecar-client.js';
import type { SessionReader } from './contracts.js';
import { SessionQueryError } from './errors.js';


export interface RuntimeSessionSource {
  listSessionProjection(): Promise<unknown[]>;
  sessionSummaryAuthoritative(sessionId: string): Promise<AgentSession>;
  listMessageHistory(sessionId: string): Promise<unknown[]>;
}

function transportFailure(error: unknown): SessionQueryError | null {
  if (
    error instanceof RuntimeSidecarError ||
    error instanceof RuntimeSidecarTransportError ||
    error instanceof AgentProjectionUnavailableError
  )
    return new SessionQueryError(
      'RUNTIME_UNAVAILABLE',
      `Agent runtime history is unavailable: ${error.message}`,
    );
  
  if (
    error instanceof Error &&
    error.message === 'Runtime sidecar client is not configured.'
  )
    return new SessionQueryError(
      'RUNTIME_UNAVAILABLE',
      'Agent runtime history is unavailable in this process.',
    );
  return null;
}

function missingSession(sessionId: string): SessionQueryError {
  return new SessionQueryError(
    'SESSION_NOT_FOUND',
    `Session ${sessionId} was not found.`,
  );
}






export function createRuntimeSessionReader(
  source: RuntimeSessionSource = {
    listSessionProjection: () => runtimeSessionControl.listSessionProjection(),
    sessionSummaryAuthoritative: (sessionId) => runtimeSessionControl.sessionSummaryAuthoritative(sessionId),
    listMessageHistory: (sessionId) => runtimeHistory.listMessageHistory(sessionId),
  },
): SessionReader {
  return {
    async listSessions() {
      try {
        const items = await source.listSessionProjection();
        return items.filter(
          (item): item is AgentSession =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as { id?: unknown }).id === 'string',
        );
      } catch (error) {
        throw transportFailure(error) ?? error;
      }
    },
    async getSession(sessionId) {
      try {
        return await source.sessionSummaryAuthoritative(sessionId);
      } catch (error) {
        if (
          error instanceof RuntimeSidecarError &&
          error.code === 'PROJECTION_MISSING'
        )
          throw missingSession(sessionId);
        throw transportFailure(error) ?? error;
      }
    },
    async listMessages(sessionId) {
      try {
        const items = await source.listMessageHistory(sessionId);
        return items.filter(
          (item): item is AgentRuntimeMessage =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as { id?: unknown }).id === 'string',
        );
      } catch (error) {
        throw transportFailure(error) ?? error;
      }
    },
  };
}
