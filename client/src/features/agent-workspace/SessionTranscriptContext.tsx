import { createContext, useContext, type ReactNode } from "react";
import { useSessionWorkspaceEnvironment } from "./SessionEnvironmentContext";
import type { FileLinkRoot } from "./fileLink";

export interface TranscriptSessionScope {
  
  sessionId: string | null;
  
  workspacePath: string | null;
  roots: readonly FileLinkRoot[];
}

interface ScopedSession {
  sessionId: string | null;
  workspacePath?: string | null;
  roots?: readonly FileLinkRoot[];
}

const TranscriptSessionContext = createContext<ScopedSession | null>(null);









export function TranscriptSessionProvider({
  sessionId,
  workspacePath,
  roots,
  children,
}: {
  sessionId: string | null | undefined;
  workspacePath?: string | null;
  roots?: readonly FileLinkRoot[];
  children: ReactNode;
}) {
  return (
    <TranscriptSessionContext.Provider
      value={{ sessionId: sessionId ?? null, workspacePath, roots }}
    >
      {children}
    </TranscriptSessionContext.Provider>
  );
}

export function useTranscriptSession(): TranscriptSessionScope {
  const scoped = useContext(TranscriptSessionContext);
  
  const polled = useSessionWorkspaceEnvironment(null);

  if (!scoped) {
    return {
      sessionId: polled.sessionId,
      workspacePath: polled.environment?.workspacePath ?? null,
      roots: polled.environment?.repositories ?? [],
    };
  }

  const inherited =
    polled.sessionId === scoped.sessionId
      ? (polled.environment?.workspacePath ?? null)
      : null;
  return {
    sessionId: scoped.sessionId,
    workspacePath: scoped.workspacePath ?? inherited,
    roots: scoped.roots ?? (polled.sessionId === scoped.sessionId
      ? polled.environment?.repositories ?? []
      : []),
  };
}
