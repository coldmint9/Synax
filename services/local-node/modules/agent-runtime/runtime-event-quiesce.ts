


















const TERMINAL_EVENT_TYPES = new Set(["session_archived", "session_deleted"]);

const quiescedSessions = new Set<string>();

export function isSessionEventsQuiesced(sessionId: string): boolean {
  return quiescedSessions.has(sessionId);
}


export function allowsRuntimeBusEvent(event: {
  type: string;
  sessionId: string;
}): boolean {
  return (
    !quiescedSessions.has(event.sessionId) ||
    TERMINAL_EVENT_TYPES.has(event.type)
  );
}






export function quiesceSessionEvents(sessionIds: Iterable<string>): () => void {
  const ids = [...sessionIds];
  for (const id of ids) quiescedSessions.add(id);
  return () => {
    for (const id of ids) quiescedSessions.delete(id);
  };
}

export async function withSessionEventsQuiesced<T>(
  sessionIds: Iterable<string>,
  run: () => Promise<T> | T,
): Promise<T> {
  const unquiesce = quiesceSessionEvents(sessionIds);
  try {
    return await run();
  } finally {
    unquiesce();
  }
}
