import { BrowserSession, type BrowserSessionConfig } from "./browser-session.js";







const sessions = new Map<string, BrowserSession>();


const MAX_BROWSER_SESSIONS = 4;
const IDLE_TTL_MS = 10 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

let sweeper: ReturnType<typeof setInterval> | null = null;

function startSweeper(): void {
  if (sweeper) return;
  sweeper = setInterval(() => {
    void sweepIdleSessions();
  }, SWEEP_INTERVAL_MS);
  
  sweeper.unref?.();
}

async function sweepIdleSessions(): Promise<void> {
  for (const [sessionId, session] of sessions) {
    if (session.idleMs < IDLE_TTL_MS) continue;
    sessions.delete(sessionId);
    await session
      .dispose(`Idle for over ${Math.round(IDLE_TTL_MS / 60_000)} minutes.`)
      .catch(() => undefined);
  }
}

export function getBrowserSession(sessionId: string): BrowserSession | undefined {
  const session = sessions.get(sessionId);
  return session && !session.disposed ? session : undefined;
}

export async function acquireBrowserSession(
  config: BrowserSessionConfig,
): Promise<BrowserSession> {
  const existing = sessions.get(config.sessionId);
  if (existing && !existing.disposed) {
    existing.touch();
    return existing;
  }
  if (sessions.size >= MAX_BROWSER_SESSIONS) {
    
    const oldest = [...sessions.entries()].sort(
      (a, b) => b[1].idleMs - a[1].idleMs,
    )[0];
    if (oldest) {
      sessions.delete(oldest[0]);
      await oldest[1].dispose("Evicted: too many concurrent browser sessions.").catch(
        () => undefined,
      );
    }
  }
  const session = new BrowserSession(config);
  sessions.set(config.sessionId, session);
  startSweeper();
  return session;
}

export async function closeBrowserSession(
  sessionId: string,
  reason: string,
): Promise<void> {
  const session = sessions.get(sessionId);
  if (!session) return;
  sessions.delete(sessionId);
  await session.dispose(reason).catch(() => undefined);
}


export async function closeAllBrowserSessions(reason: string): Promise<void> {
  if (sweeper) {
    clearInterval(sweeper);
    sweeper = null;
  }
  const closing = [...sessions.entries()].map(async ([sessionId, session]) => {
    sessions.delete(sessionId);
    await session.dispose(reason).catch(() => undefined);
  });
  await Promise.all(closing);
}


export function resetBrowserSessionsForTests(): void {
  if (sweeper) {
    clearInterval(sweeper);
    sweeper = null;
  }
  sessions.clear();
}
