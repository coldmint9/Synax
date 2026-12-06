import { fork, type ChildProcess } from "node:child_process";
import { runtimeAsset } from "../../infrastructure/runtime/runtime-paths.js";

interface Registration {
  resolve(): void;
  reject(error: Error): void;
  finish(): void;
  failCleanup(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  
  forgetTimer?: ReturnType<typeof setTimeout>;
}

export interface ProcessGroupGuard {
  ready: Promise<void>;
  closed: Promise<void>;
  release(): Promise<void>;
}










export const GUARDIAN_IDLE_CLOSE_MS = 30_000;







export const RELEASE_ACK_TIMEOUT_MS = 60_000;








export const GUARDIAN_SWEEP_INTERVAL_MS = 30_000;

class ProcessGuardian {
  
  private child?: ChildProcess;
  private readonly groups = new Map<number, Registration>();
  private failed?: Error;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private sweep?: ReturnType<typeof setInterval>;
  private closing = false;

  private ensureChild(): ChildProcess {
    if (this.child) return this.child;
    const child = fork(runtimeAsset(
      import.meta.url,
      "../../../worker/jobs/process-guardian.cjs",
      "workers/process-guardian.cjs",
    ), [], {
      detached: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    this.child = child;
    child.on("message", (message: unknown) => {
      const reply = message as { type?: string; pid?: number } | null;
      if (typeof reply?.pid !== "number") return;
      const group = this.groups.get(reply.pid);
      if (group && reply.type === "registered") {
        clearTimeout(group.timer);
        group.resolve();
      } else if (group && reply.type === "released") {
        group.resolve();
        group.finish();
        this.forget(reply.pid);
      }
    });
    child.once("error", (error) => this.fail(error));
    child.once("disconnect", () => {
      if (!this.closing) this.fail(new Error("Process guardian disconnected."));
    });
    child.once("exit", () => {
      if (this.child !== child) return;
      this.child = undefined;
      if (this.closing) {
        this.closing = false;
        if (guardian === this) guardian = undefined;
        return;
      }
      this.fail(new Error("Process guardian exited."));
    });
    
    child.unref();
    child.channel?.unref();
    this.startSweep();
    return child;
  }

  



  private forget(pid: number, settle?: (group: Registration) => void): void {
    const group = this.groups.get(pid);
    if (!group) return;
    settle?.(group);
    clearTimeout(group.timer);
    if (group.forgetTimer) clearTimeout(group.forgetTimer);
    this.groups.delete(pid);
    if (this.groups.size > 0) return;
    const child = this.child;
    child?.unref();
    child?.channel?.unref();
    this.scheduleIdleClose();
  }

  



  private startSweep(): void {
    if (this.sweep) return;
    this.sweep = setInterval(() => {
      for (const [pid, group] of [...this.groups]) {
        
        if (group.forgetTimer || isProcessAlive(pid)) continue;
        this.forget(pid, (item) => { item.resolve(); item.finish(); });
      }
      if (this.groups.size === 0 && this.child) this.scheduleIdleClose();
    }, GUARDIAN_SWEEP_INTERVAL_MS);
    this.sweep.unref();
  }

  private stopSweep(): void {
    if (!this.sweep) return;
    clearInterval(this.sweep);
    this.sweep = undefined;
  }

  
  private scheduleIdleClose(): void {
    if (this.idleTimer || !this.child) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.groups.size > 0) return;
      const child = this.child;
      this.child = undefined;
      this.closing = true;
      this.stopSweep();
      try { child?.disconnect(); } catch {  }
      try { child?.kill(); } catch {  }
      if (guardian === this) guardian = undefined;
    }, GUARDIAN_IDLE_CLOSE_MS);
    this.idleTimer.unref();
  }

  private fail(error: Error): void {
    if (this.failed) return;
    this.failed = error;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    for (const [pid, group] of this.groups) {
      clearTimeout(group.timer);
      if (group.forgetTimer) clearTimeout(group.forgetTimer);
      
      try { process.kill(-pid, "SIGKILL"); } catch {  }
      group.reject(error);
      group.failCleanup(error);
    }
    this.groups.clear();
    this.stopSweep();
    const child = this.child;
    this.child = undefined;
    child?.unref();
    child?.channel?.unref();
    if (guardian === this) guardian = undefined;
    if (child?.connected) child.disconnect();
  }

  register(pid: number, ownerId: string): ProcessGroupGuard {
    if (this.failed) throw this.failed;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const child = this.ensureChild();
    
    child.ref();
    child.channel?.ref();
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    let finish!: () => void;
    let failCleanup!: (error: Error) => void;
    const ready = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    const closed = new Promise<void>((yes, no) => { finish = yes; failCleanup = no; });
    
    void closed.catch(() => {});
    const timer = setTimeout(() => this.fail(new Error("Process guardian registration timed out.")), 10_000);
    timer.unref();
    this.groups.set(pid, { resolve, reject, finish, failCleanup, timer });
    child.send({ type: "register", pid, ownerId }, (error) => {
      if (error) this.fail(error);
    });
    let releasing = false;
    return { ready, closed, release: () => {
      if (!releasing) { releasing = true; this.release(pid); }
      
      let timeout: ReturnType<typeof setTimeout>;
      return Promise.race([closed, new Promise<never>((_, no) => {
        timeout = setTimeout(() => no(new Error("Owned process cleanup timed out.")), 10_000);
        timeout.unref();
      })]).finally(() => clearTimeout(timeout));
    } };
  }

  release(pid: number): void {
    const group = this.groups.get(pid);
    if (!group) return;
    
    clearTimeout(group.timer);
    group.resolve();
    
    group.forgetTimer = setTimeout(() => {
      try { process.kill(-pid, "SIGKILL"); } catch {  }
      this.forget(pid, (item) =>
        item.failCleanup(new Error("Process guardian release was not acknowledged.")));
    }, RELEASE_ACK_TIMEOUT_MS);
    group.forgetTimer.unref();
    const child = this.child;
    if (child?.connected) child.send({ type: "release", pid }, (error) => {
      if (error) {
        try { process.kill(-pid, "SIGKILL"); } catch {  }
        this.fail(error);
      }
    });
  }
}


function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

let guardian: ProcessGuardian | undefined;


export function guardOwnedProcessGroup(pid: number, ownerId: string): ProcessGroupGuard {
  guardian ??= new ProcessGuardian();
  return guardian.register(pid, ownerId);
}

export function guardProcessGroup(child: ChildProcess, ownerId: string): ProcessGroupGuard {
  if (!child.pid) throw new Error("Command process did not start.");
  const guard = guardOwnedProcessGroup(child.pid, ownerId);
  child.once("exit", () => { void guard.release().catch(() => {}); });
  return guard;
}
