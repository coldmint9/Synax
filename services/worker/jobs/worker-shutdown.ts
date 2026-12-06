import { Worker } from 'node:worker_threads';







export const WORKER_SHUTDOWN_TIMEOUT_MS = 2_500;
export const WORKER_EXIT_WATCHDOG_MS = 3_000;



export function startExitWatchdog(timeoutMs = WORKER_EXIT_WATCHDOG_MS): () => void {
  const watchdog = new Worker(`
    const { workerData } = require('node:worker_threads');
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), workerData);
  `, { eval: true, workerData: timeoutMs, execArgv: [] });
  watchdog.on('error', () => {});
  return () => { void watchdog.terminate(); };
}



export function createWorkerShutdown(options: {
  abort(reason: string): void;
  cleanup(reason: string): Promise<unknown>[];
  flush?(): Promise<void>;
  report(error: unknown): void;
  exit(code: number): void;
  timeoutMs?: number;
  startWatchdog?(): () => void;
}) {
  let stopping = false;
  return (reason: string) => {
    if (stopping) return;
    stopping = true;
    const stopWatchdog = options.startWatchdog?.();
    let exited = false;
    const finish = (code: number) => {
      if (exited) return;
      exited = true;
      clearTimeout(deadline);
      stopWatchdog?.();
      options.exit(code);
    };
    const deadline = setTimeout(() => {
      try { options.report(new Error(`Worker shutdown timed out: ${reason}`)); }
      finally { finish(1); }
    }, options.timeoutMs ?? WORKER_SHUTDOWN_TIMEOUT_MS);
    
    void (async () => {
      let failed = false;
      try { options.abort(reason); } catch (error) { failed = true; options.report(error); }
      try {
        const results = await Promise.allSettled(options.cleanup(reason));
        for (const result of results) if (result.status === 'rejected') {
          failed = true; options.report(result.reason);
        }
      } catch (error) { failed = true; options.report(error); }
      try { await options.flush?.(); } catch (error) { failed = true; options.report(error); }
      finish(failed ? 1 : 0);
    })().catch(error => {
      try { options.report(error); } finally { finish(1); }
    });
  };
}
