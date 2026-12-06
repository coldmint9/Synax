import type { TerminalDrivability, TerminalTransport } from "../../../../packages/contracts/terminal-session.js";
import { TerminalUseError } from "./errors.js";


export interface RegisteredSession {
  sessionId: string;
  projectId: string;
  terminalId: string;
  transport: TerminalTransport;
  drivability: TerminalDrivability;
  title: string;
  subtitle: string;
  
  ownerSessionId: string | null;
  
  requestKey: string;
  createdAt: string;
  
  cursor: number;
  lastCommand?: { command: string; exitCode: number | null; durationMs: number };
}





export class SessionRegistry {
  private readonly byId = new Map<string, RegisteredSession>();
  private readonly byTerminal = new Map<string, string>();
  private readonly byKey = new Map<string, string>();

  add(session: RegisteredSession): RegisteredSession {
    this.byId.set(session.sessionId, session);
    this.byTerminal.set(session.terminalId, session.sessionId);
    this.byKey.set(session.requestKey, session.sessionId);
    return session;
  }

  get(sessionId: string): RegisteredSession | undefined {
    return this.byId.get(sessionId);
  }

  
  require(sessionId: string, projectId?: string): RegisteredSession {
    const session = this.byId.get(sessionId);
    if (!session || (projectId !== undefined && session.projectId !== projectId))
      throw new TerminalUseError("SESSION_NOT_FOUND", `Terminal session not found: ${sessionId}`, 404);
    return session;
  }

  forTerminal(terminalId: string): RegisteredSession | undefined {
    const sessionId = this.byTerminal.get(terminalId);
    return sessionId ? this.byId.get(sessionId) : undefined;
  }

  byRequestKey(requestKey: string): RegisteredSession | undefined {
    const sessionId = this.byKey.get(requestKey);
    return sessionId ? this.byId.get(sessionId) : undefined;
  }

  
  all(projectId?: string): RegisteredSession[] {
    return [...this.byId.values()]
      .filter((session) => projectId === undefined || session.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  setCursor(sessionId: string, cursor: number): void {
    const session = this.byId.get(sessionId);
    if (session && cursor > session.cursor) session.cursor = cursor;
  }

  recordCommand(sessionId: string, lastCommand: RegisteredSession["lastCommand"]): void {
    const session = this.byId.get(sessionId);
    if (session && lastCommand) session.lastCommand = lastCommand;
  }

  remove(sessionId: string): RegisteredSession | undefined {
    const session = this.byId.get(sessionId);
    if (!session) return undefined;
    this.byId.delete(sessionId);
    this.byTerminal.delete(session.terminalId);
    if (this.byKey.get(session.requestKey) === sessionId) this.byKey.delete(session.requestKey);
    return session;
  }
}
