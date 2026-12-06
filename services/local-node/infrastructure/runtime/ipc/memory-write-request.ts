import { randomUUID } from 'node:crypto';
import type {
  MemoryWriteCandidate,
  MemoryWriteResult,
} from '../../../../../packages/memory/src/contracts.js';
import { sendAgentSessionToParent } from './agent-session-protocol.js';













export const MEMORY_WRITE_TIMEOUT_MS = 5_000;

interface PendingWrite {
  resolve: (result: MemoryWriteResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, PendingWrite>();

const UNAVAILABLE: MemoryWriteResult = {
  status: 'rejected',
  reason: 'unavailable',
};






function workerSessionId(): string | null {
  const raw = process.env.AGENT_SESSION_INIT;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { sessionId?: unknown };
    return typeof parsed.sessionId === 'string' && parsed.sessionId
      ? parsed.sessionId
      : null;
  } catch {
    return null;
  }
}







export function passThroughMemoryCandidate(
  candidate: MemoryWriteCandidate,
): MemoryWriteCandidate {
  return {
    ...candidate,
    ...(candidate.scope ? { scope: candidate.scope } : {}),
    ...(candidate.subjectId ? { subjectId: candidate.subjectId } : {}),
    ...(candidate.facet ? { facet: candidate.facet } : {}),
    ...(candidate.pinned === true ? { pinned: true } : {}),
    ...(candidate.correction ? { correction: candidate.correction } : {}),
  };
}

export function requestParentMemoryWrite(
  candidate: MemoryWriteCandidate,
  timeoutMs: number = MEMORY_WRITE_TIMEOUT_MS,
): Promise<MemoryWriteResult> {
  const sessionId = workerSessionId() ?? candidate.origin.sessionId;
  if (!sessionId) return Promise.resolve(UNAVAILABLE);

  const requestId = randomUUID();
  return new Promise<MemoryWriteResult>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      resolve(UNAVAILABLE);
    }, timeoutMs);
    timer.unref?.();
    pending.set(requestId, { resolve, timer });
    const sent = sendAgentSessionToParent({
      type: 'memory:write',
      requestId,
      sessionId,
      candidate: passThroughMemoryCandidate(candidate),
    });
    if (!sent) {
      clearTimeout(timer);
      pending.delete(requestId);
      resolve(UNAVAILABLE);
    }
  });
}


export function resolveParentMemoryWrite(
  message: { requestId: string; result?: MemoryWriteResult },
): void {
  const entry = pending.get(message.requestId);
  if (!entry) return;
  pending.delete(message.requestId);
  clearTimeout(entry.timer);
  entry.resolve(message.result ?? UNAVAILABLE);
}


export function pendingMemoryWriteCount(): number {
  return pending.size;
}


export function resetParentMemoryWrites(): void {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.resolve(UNAVAILABLE);
  }
  pending.clear();
}
