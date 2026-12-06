import { useCallback, useRef } from "react";
import {
  sessionLifecycleTransition,
  sessionPhase,
  type SessionLifecycleSnapshot,
  type SessionLifecycleTransition,
  type SessionPhase,
} from "./sessionLifecycle";
















export interface SessionLifecycle {
  phase: SessionPhase;
  
  flush(): void;
}

interface CommittedLifecycle {
  scope: string;
  activity: SessionLifecycleSnapshot;
  phase: SessionPhase;
}

interface RenderedLifecycle {
  scope: string;
  activity: SessionLifecycleSnapshot;
  phase: SessionPhase;
  pending: SessionLifecycleTransition | null;
}

const sameSnapshot = (
  a: SessionLifecycleSnapshot,
  b: SessionLifecycleSnapshot,
): boolean =>
  a.activeTurn === b.activeTurn &&
  a.stepId === b.stepId &&
  a.hasReplyText === b.hasReplyText &&
  a.hasToolCall === b.hasToolCall;

export function useSessionLifecycle(
  scope: string,
  activity: SessionLifecycleSnapshot,
  onTransition: (transition: SessionLifecycleTransition) => void,
): SessionLifecycle {
  const handler = useRef(onTransition);
  handler.current = onTransition;

  
  
  
  const committed = useRef<CommittedLifecycle | null>(null);
  const rendered = useRef<RenderedLifecycle | null>(null);
  let last = committed.current;
  if (last === null) {
    last = { scope, activity, phase: sessionPhase(activity, "idle") };
    committed.current = last;
  }

  const sameScope = last.scope === scope;
  const previousActivity = sameScope ? last.activity : activity;
  const previousPhase = sameScope ? last.phase : "idle";
  const phase = sessionPhase(activity, previousPhase);
  const pending =
    sameScope && !sameSnapshot(previousActivity, activity)
      ? sessionLifecycleTransition(previousActivity, activity)
      : null;
  rendered.current = { scope, activity, phase, pending };

  const flush = useCallback(() => {
    const current = rendered.current;
    if (!current) return;
    committed.current = {
      scope: current.scope,
      activity: current.activity,
      phase: current.phase,
    };
    const transition = current.pending;
    current.pending = null;
    if (transition) handler.current(transition);
  }, []);

  return { phase, flush };
}
