import { sessionHooks } from './session-hooks.js';











export const MEMORY_DISTILL_HOOK_ID = 'memory-distill';

export interface DistillWiringDeps {
  
  mode: () => 'off' | 'read' | 'full';
  
  write: () => ((candidate: DistillCandidateInput) => unknown) | null;
  transcript: (
    sessionId: string,
    runId: string,
  ) =>
    | { userText: string; assistantText: string }
    | Promise<{ userText: string; assistantText: string }>;
  logger?: { info: (message: string) => void };
  projectId: (sessionId: string) => string;
  distill?: (
    input: DistillTurnInput,
  ) => Promise<DistillCandidate[] | null> | DistillCandidate[] | null;
  knownTitles?: (projectId: string) => readonly string[];
  gate?: (input: { userText: string; assistantText: string }) => boolean;
}

export interface DistillCandidate {
  kind: string;
  title: string;
  content: string;
  confidence: number;
}

export interface DistillTurnInput {
  sessionId: string;
  projectId: string;
  userText: string;
  assistantText: string;
  knownTitles?: readonly string[];
}

export interface DistillCandidateInput {
  projectId: string;
  sessionId: string;
  kind: string;
  title: string;
  content: string;
  confidence: number;
}

export interface MemoryDistillWiring {
  register(): void;
  unregister(): void;
  enqueue(sessionId: string, runId: string): 'queued' | 'replaced' | 'dropped' | 'skipped';
  stats(): { queued: number; running: number; active: number };
}

export function createMemoryDistill(
  _deps: DistillWiringDeps,
  _options: { concurrency?: number; maxQueue?: number } = {},
): MemoryDistillWiring {
  return {
    register() {
      
    },
    unregister() {
      sessionHooks.unregister(MEMORY_DISTILL_HOOK_ID);
    },
    enqueue(_sessionId, _runId) {
      return 'skipped';
    },
    stats() {
      return { queued: 0, running: 0, active: 0 };
    },
  };
}
