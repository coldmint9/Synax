import { logger } from '../../infrastructure/runtime/logger.js';
import { runtimeSessionControl } from './sidecar/runtime-session-control.js';


export interface AnsweredInteractionHandlers {
  
  resume: (sessionId: string) => void;
  
  continue: (sessionId: string, interactionId: string) => Promise<void> | void;
}


const CONTINUE_ATTEMPTS = 3;

let pending: Promise<void> | undefined;
let generation = 0;
const continued = new Map<string, number>();


export function recoverAnsweredInteractionsOnce(
  handlers: AnsweredInteractionHandlers,
): Promise<void> {
  return pending ??= recover(handlers).finally(() => { pending = undefined; });
}

function answeredInteraction(value: unknown):
  | { id: string; runId: string; kind: string; createdAt: string }
  | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const interaction = value as {
    id?: unknown;
    runId?: unknown;
    kind?: unknown;
    status?: unknown;
    response?: unknown;
    consumedAt?: unknown;
    createdAt?: unknown;
  };
  if (
    typeof interaction.id !== 'string' ||
    typeof interaction.runId !== 'string' ||
    interaction.status === 'pending' ||
    interaction.response == null ||
    interaction.consumedAt
  )
    return undefined;
  return {
    id: interaction.id,
    runId: interaction.runId,
    kind: typeof interaction.kind === 'string' ? interaction.kind : '',
    createdAt: typeof interaction.createdAt === 'string' ? interaction.createdAt : '',
  };
}

async function recover(handlers: AnsweredInteractionHandlers): Promise<void> {
  const current = generation;
  const { waitingInput } = await runtimeSessionControl.sessionMaintenance();
  for (const session of waitingInput) {
    if (current !== generation) break;
    const control = await runtimeSessionControl.controlState(session.id) as { interactions?: unknown[] };
    const answered = (control.interactions ?? [])
      .map(item => answeredInteraction(item))
      .filter(item => item !== undefined);
    const { activeRunId } = session;
    if (activeRunId) {
      
      if (answered.some(item => item.runId === activeRunId) && current === generation)
        handlers.resume(session.id);
      continue;
    }
    
    const latest = answered
      .filter(item => item.kind === 'clarification')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!latest) continue;
    
    if (current !== generation) break;
    const key = `${session.id}:${latest.id}`;
    const failures = continued.get(key) ?? 0;
    if (failures >= CONTINUE_ATTEMPTS) continue;
    try {
      await handlers.continue(session.id, latest.id);
    } catch (error) {
      continued.set(key, failures + 1);
      logger.warn(
        { sessionId: session.id, interactionId: latest.id, error, failures: failures + 1 },
        'Answered form could not continue its session',
      );
    }
  }
}

export function stopAnsweredInteractionRecovery(): Promise<void> {
  generation++;
  continued.clear();
  return pending?.catch(() => {}) ?? Promise.resolve();
}
