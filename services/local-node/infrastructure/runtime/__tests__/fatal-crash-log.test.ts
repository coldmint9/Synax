import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const disposers: Array<() => void> = [];

async function load() {
  const store = await import('../log-file-store.js');
  const fatal = await import('../fatal-crash-log.js');
  return { store, fatal };
}

type Listener = (...args: unknown[]) => void;

const listenersOf = (process as unknown as { listeners: (event: string) => Listener[] }).listeners.bind(process);


function addedListener(event: 'uncaughtException' | 'unhandledRejection'): Listener {
  const handlers = listenersOf(event);
  return handlers[handlers.length - 1];
}

describe('fatal-crash-log', () => {
  beforeEach(async () => {
    const { clearDailyLogFilesForTests } = await import('../log-file-store.js');
    await clearDailyLogFilesForTests();
  });

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) dispose();
    const { clearDailyLogFilesForTests } = await import('../log-file-store.js');
    await clearDailyLogFilesForTests();
    vi.restoreAllMocks();
  });

  it('writes the crash synchronously, before the buffered log is flushed', async () => {
    const { store, fatal } = await load();

    fatal.recordFatalCrash('uncaughtException', new Error('boom at the boundary'));

    
    const text = fs.readFileSync(store.getApiLogFilePath(), 'utf8');
    expect(text).toContain('FATAL uncaughtException');
    expect(text).toContain('boom at the boundary');
    expect(text).toContain('fatal-crash-log.test');
  });

  it('records a rejection reason that is not an Error', async () => {
    const { store, fatal } = await load();

    fatal.recordFatalCrash('unhandledRejection', { code: 'E_FAIL', detail: 'persist rejected' });

    const text = fs.readFileSync(store.getApiLogFilePath(), 'utf8');
    expect(text).toContain('FATAL unhandledRejection');
    expect(text).toContain('E_FAIL');
  });

  it('drains buffered logs before exiting on an uncaught exception', async () => {
    const { fatal } = await load();
    const exit = vi.fn();
    const drain = vi.fn(async () => {});

    disposers.push(fatal.installFatalCrashHandlers({ exit, drain }));
    addedListener('uncaughtException')(new Error('kaboom'));

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(drain).toHaveBeenCalledTimes(1);
  });

  it('keeps the service running on an unhandled rejection by default', async () => {
    const { store, fatal } = await load();
    const exit = vi.fn();

    disposers.push(fatal.installFatalCrashHandlers({ exit, exitOnUnhandledRejection: false }));
    addedListener('unhandledRejection')('leaked rejection');

    expect(exit).not.toHaveBeenCalled();
    expect(fs.readFileSync(store.getApiLogFilePath(), 'utf8')).toContain('leaked rejection');
  });

  it('exits on an unhandled rejection when strict handling is requested', async () => {
    const { fatal } = await load();
    const exit = vi.fn();

    disposers.push(fatal.installFatalCrashHandlers({ exit, exitOnUnhandledRejection: true }));
    addedListener('unhandledRejection')('fatal rejection');

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  });

  it('never exits for a session_unavailable rejection, even with strict handling', async () => {
    const { store, fatal } = await load();
    const exit = vi.fn();

    disposers.push(fatal.installFatalCrashHandlers({ exit, exitOnUnhandledRejection: true }));
    addedListener('unhandledRejection')(
      Object.assign(new Error('session unavailable (corrupt): history cannot be replayed'), {
        name: 'RuntimeSidecarError',
        code: 'session_unavailable',
        kind: 'corrupt',
      }),
    );

    expect(exit).not.toHaveBeenCalled();
    const text = fs.readFileSync(store.getApiLogFilePath(), 'utf8');
    
    expect(text).toContain('WARN unhandledRejection');
    expect(text).toContain('session_unavailable');
    expect(text).not.toContain('FATAL');
  });

  it('still exits for other rejections while strict handling is on', async () => {
    const { store, fatal } = await load();
    const exit = vi.fn();

    disposers.push(fatal.installFatalCrashHandlers({ exit, exitOnUnhandledRejection: true }));
    addedListener('unhandledRejection')(Object.assign(new Error('disk lost'), { code: 'EIO' }));

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(fs.readFileSync(store.getApiLogFilePath(), 'utf8')).toContain('FATAL unhandledRejection');
  });

  it('exits even when draining never settles', async () => {
    const { fatal } = await load();
    const exit = vi.fn();

    disposers.push(fatal.installFatalCrashHandlers({
      exit,
      drain: () => new Promise<void>(() => {}),
      drainTimeoutMs: 10,
    }));
    addedListener('uncaughtException')(new Error('stuck drain'));

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  });

  it('removes both handlers when disposed', async () => {
    const { fatal } = await load();
    const before = process.listenerCount('uncaughtException');
    const beforeRejection = process.listenerCount('unhandledRejection');

    const dispose = fatal.installFatalCrashHandlers({ exit: vi.fn() });
    expect(process.listenerCount('uncaughtException')).toBe(before + 1);
    expect(process.listenerCount('unhandledRejection')).toBe(beforeRejection + 1);

    dispose();
    expect(process.listenerCount('uncaughtException')).toBe(before);
    expect(process.listenerCount('unhandledRejection')).toBe(beforeRejection);
  });
});
