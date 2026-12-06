







import type { AgentSession, AgentSessionStatus } from '../contracts.js';
import { sessionStatusOf } from '../session-query/query.js';
import type { SessionControlAction, SessionSendDelivery } from './contracts.js';
import { SessionControlError } from './errors.js';


export const SESSION_LIVE_STATUSES: ReadonlySet<AgentSessionStatus> = new Set<AgentSessionStatus>([
  'queued',
  'running',
  'stopping',
  'waiting_permission',
  'waiting_input',
]);

export function isLiveSession(session: AgentSession): boolean {
  return SESSION_LIVE_STATUSES.has(sessionStatusOf(session));
}






export function isStoppedByUser(session: AgentSession): boolean {
  return Boolean(session.sessionMetadata?.manualStop);
}

export interface SessionControlScope {
  actor: AgentSession;
  target: AgentSession;
  action: SessionControlAction | 'send';
}










export function assertSessionControllable(scope: SessionControlScope): void {
  const { actor, target, action } = scope;
  if (actor.parentSessionId)
    throw new SessionControlError(
      'ACTOR_NOT_ROOT',
      'Only a root conversation drives other conversations; a child uses subagent.lifecycle, super.message or the flow tools for the sessions it owns.',
    );
  if (target.id === actor.id)
    throw new SessionControlError('SELF_TARGET', 'A conversation cannot send to or manage itself.');
  const metadata = target.sessionMetadata ?? {};
  if (metadata.deletedAt || metadata.forkPreparing)
    throw new SessionControlError('SESSION_NOT_FOUND', `Session ${target.id} was not found.`, 'failed');
  if (target.parentSessionId)
    throw new SessionControlError(
      'TARGET_NOT_ROOT',
      `Session ${target.id} is a supervised child; its supervisor drives it. Use subagent.lifecycle message, super.message or the flow tools instead.`,
    );
  const archived = Boolean(metadata.archivedAt);
  if (action === 'unarchive' && !archived)
    throw new SessionControlError('TARGET_NOT_ARCHIVED', `Session ${target.id} is not archived.`);
  if (action !== 'unarchive' && archived)
    throw new SessionControlError('TARGET_ARCHIVED', `Session ${target.id} is archived; unarchive it first.`);
}










export function resolveDelivery(target: AgentSession, delivery: SessionSendDelivery): 'inject' | 'queue' {
  const live = isLiveSession(target);
  if (delivery === 'inject' || (delivery === 'auto' && live)) {
    if (!live)
      throw new SessionControlError(
        'TARGET_NOT_RUNNING',
        `Session ${target.id} has no live run to inject into; use delivery auto or queue.`,
      );
    return 'inject';
  }
  if (isStoppedByUser(target))
    throw new SessionControlError(
      'TARGET_STOPPED',
      `Session ${target.id} was stopped by the user; an agent message does not reopen it. Ask the user before continuing that conversation.`,
    );
  return 'queue';
}
