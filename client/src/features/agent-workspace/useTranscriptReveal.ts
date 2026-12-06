import { useRef, useState, type RefObject } from "react";









export function useTranscriptReveal(
  _root: RefObject<HTMLDivElement | null>,
  sessionId: string | null,
  ready: boolean,
  active: boolean,
) {
  const [revealedFor, setRevealedFor] = useState<string | null>(null);
  const lastSessionId = useRef(sessionId);

  
  
  if (lastSessionId.current !== sessionId) {
    lastSessionId.current = sessionId;
    setRevealedFor(null);
  }
  
  
  if (sessionId !== null && ready && active && revealedFor !== sessionId) {
    setRevealedFor(sessionId);
  }

  return revealedFor === sessionId && sessionId !== null;
}
