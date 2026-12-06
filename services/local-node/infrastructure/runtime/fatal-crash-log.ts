import { appendFileSync } from 'node:fs';
import { resolveDailyLogFilePath } from './log-file-store.js';
import { formatLogTimestamp } from './log-retention.js';


export type FatalCrashKind = 'uncaughtException' | 'unhandledRejection';


const DRAIN_TIMEOUT_MS = 2_000;

export interface FatalCrashOptions {
  
  exitOnUnhandledRejection?: boolean;
  
  drain?: () => Promise<void>;
  
  exit?: (code: number) => void;
  
  drainTimeoutMs?: number;
}

function describeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      name: error.name,
      message: error.message,
      ...(typeof code === 'string' ? { code } : {}),
      stack: error.stack,
      ...(error.cause === undefined ? {} : { cause: String(error.cause) }),
    };
  }
  try {
    return { value: typeof error === 'string' ? error : JSON.stringify(error) };
  } catch {
    return { value: Object.prototype.toString.call(error) };
  }
}








export function isSessionUnavailableRejection(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  return (reason as { code?: unknown }).code === 'session_unavailable';
}

function appendCrashLine(level: 'FATAL' | 'WARN', kind: FatalCrashKind, error: unknown): string {
  const line = `${formatLogTimestamp()} ${level} ${kind} ${JSON.stringify(describeError(error))}`;
  try {
    appendFileSync(resolveDailyLogFilePath(), `${line}\n`, { mode: 0o600 });
  } catch {
    try {
      process.stderr.write(`${line}\n`);
    } catch {
    }
  }
  return line;
}








export function recordFatalCrash(kind: FatalCrashKind, error: unknown): string {
  return appendCrashLine('FATAL', kind, error);
}







export function recordSessionUnavailableRejection(reason: unknown): string {
  return appendCrashLine('WARN', 'unhandledRejection', reason);
}









export function installFatalCrashHandlers(options: FatalCrashOptions = {}): () => void {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const drainTimeoutMs = options.drainTimeoutMs ?? DRAIN_TIMEOUT_MS;
  const exitOnUnhandledRejection = options.exitOnUnhandledRejection
    ?? process.env.SYNAX_FATAL_ON_UNHANDLED_REJECTION === '1';

  const drainThenExit = (code: number): void => {
    let drain: Promise<void>;
    try {
      drain = options.drain?.() ?? Promise.resolve();
    } catch {
      drain = Promise.resolve();
    }
    const timeout = new Promise<void>(resolve => {
      setTimeout(resolve, drainTimeoutMs);
    });
    void Promise.race([drain.catch(() => {}), timeout]).finally(() => exit(code));
  };

  const onUncaughtException = (error: unknown): void => {
    recordFatalCrash('uncaughtException', error);
    drainThenExit(1);
  };
  const onUnhandledRejection = (reason: unknown): void => {
    
    if (isSessionUnavailableRejection(reason)) {
      recordSessionUnavailableRejection(reason);
      return;
    }
    recordFatalCrash('unhandledRejection', reason);
    if (exitOnUnhandledRejection) drainThenExit(1);
  };

  process.on('uncaughtException', onUncaughtException);
  process.on('unhandledRejection', onUnhandledRejection);

  return () => {
    process.off('uncaughtException', onUncaughtException);
    process.off('unhandledRejection', onUnhandledRejection);
  };
}
