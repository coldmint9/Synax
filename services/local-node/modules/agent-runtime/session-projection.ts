import type { AgentSession } from './contracts.js';

const SYNAX_PROFILES = new Set(['synax', 'goal']);
const CANONICAL_SESSION_STATUSES = new Set<AgentSession['status']>([
  'stopping',
  'queued',
  'running',
  'waiting_permission',
  'waiting_input',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);





const SETTLED_SESSION_STATUSES = new Set<string>([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);


export function normalizeAgentSessionStatus(status: unknown): AgentSession['status'] {
  if (status === 'paused') return 'interrupted';
  if (status === 'blocked') return 'completed';
  return CANONICAL_SESSION_STATUSES.has(status as AgentSession['status'])
    ? status as AgentSession['status']
    : 'completed';
}


export function projectSessionState(session: any): any {
  const input = session as AgentSession;
  const rawStatus: string = input.status;
  const normalizedStatus = normalizeAgentSessionStatus(rawStatus);
  const normalized = rawStatus === 'paused'
    ? { ...input, status: normalizedStatus, activeRunId: null, pendingResumeToken: null, blockedReason: null }
    : normalizedStatus === input.status ? input : { ...input, status: normalizedStatus };
  const control = normalized.sessionMetadata?.runtimeControl as { state?: string; reason?: string } | undefined;
  if (control?.state === 'unconfirmed') return { ...normalized, status: 'completed', blockedReason: null } as any;
  if (SYNAX_PROFILES.has(normalized.profileId)) {
    if (normalized.status === 'waiting_permission' || normalized.status === 'waiting_input' || normalized.status === 'queued') return normalized as any;
    if (normalized.status === 'running' || normalized.status === 'stopping') return { ...normalized, status: 'running' } as any;
    if (normalized.status === 'failed' || normalized.status === 'interrupted') return normalized as any;
    return { ...normalized, status: 'completed' } as any;
  }
  if (control?.state === 'stopping' && !SETTLED_SESSION_STATUSES.has(normalized.status)) return { ...normalized, status: 'stopping', blockedReason: control.reason ?? 'Stopping execution.' } as any;
  return normalized as any;
}









export function announcesWorkerSettle(
  message: { type: string; event?: unknown },
  current: AgentSession | undefined,
): boolean {
  if (message.type !== 'runtime:event' || !message.event || typeof message.event !== 'object')
    return false;
  const event = message.event as { type?: unknown; patch?: unknown };
  if (event.type !== 'session_changed' || !event.patch || typeof event.patch !== 'object')
    return false;
  const status = (event.patch as { status?: unknown }).status;
  if (typeof status !== 'string' || !SETTLED_SESSION_STATUSES.has(status))
    return false;
  return Boolean(
    current && !SETTLED_SESSION_STATUSES.has(normalizeAgentSessionStatus(current.status)),
  );
}












export function projectRuntimeSessionEvent(
  event: { patch?: Record<string, unknown> },
  current?: AgentSession,
): Partial<Pick<AgentSession, 'status' | 'activeRunId'>> | undefined {
  const patch = event.patch;
  if (!current || !patch) return undefined;
  if (
    !('status' in patch || 'activeRunId' in patch || 'sessionMetadata' in patch)
  )
    return undefined;
  const metadata = patch.sessionMetadata;
  const metadataPatch =
    metadata && typeof metadata === 'object'
      ? (metadata as Record<string, unknown>)
      : undefined;
  const projected = projectSessionState({
    ...current,
    ...(typeof patch.status === 'string'
      ? { status: patch.status as AgentSession['status'] }
      : {}),
    ...('activeRunId' in patch
      ? { activeRunId: patch.activeRunId as AgentSession['activeRunId'] }
      : {}),
    ...(metadataPatch
      ? { sessionMetadata: { ...current.sessionMetadata, ...metadataPatch } }
      : {}),
  });
  return {
    
    ...('status' in patch ? { status: projected.status } : {}),
    ...('activeRunId' in patch ? { activeRunId: projected.activeRunId } : {}),
    
    ...(metadataPatch && 'runtimeControl' in metadataPatch
      ? { status: projected.status }
      : {}),
  };
}




export function markRevisionedHistory(session: AgentSession): AgentSession {
  if (session.sessionMetadata?.historyStorage === 3) return session;
  return {
    ...session,
    sessionMetadata: {
      ...(session.sessionMetadata ?? {}),
      historyStorage: 3,
    },
  };
}






export function projectSessionSummary(session: AgentSession): AgentSession {
  const marked = markRevisionedHistory(session);
  const {
    latestSystemPrompt: _latestSystemPrompt,
    mcpToolDefinitions: _mcpToolDefinitions,
    inputQueue: _inputQueue,
    inputForceInjectId: _inputForceInjectId,
    ...sessionMetadata
  } = marked.sessionMetadata!;
  if (Object.keys(sessionMetadata).length === Object.keys(marked.sessionMetadata!).length)
    return marked;
  return { ...marked, sessionMetadata };
}
