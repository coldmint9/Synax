











export interface PowerSaveBlockerLike {
  start(type: "prevent-app-suspension"): number;
  stop(id: number): void;
}


export interface BackgroundThrottlingTarget {
  setBackgroundThrottling(allowed: boolean): void;
}


export const RUNTIME_ACTIVITY_MESSAGE = "synax:runtime-activity";


export function runningSessionsFromMessage(message: unknown): number | null {
  if (!message || typeof message !== "object") return null;
  const record = message as { type?: unknown; payload?: unknown };
  if (record.type !== RUNTIME_ACTIVITY_MESSAGE) return null;
  const payload = record.payload as { running?: unknown } | null | undefined;
  const running = payload?.running;
  return typeof running === "number" && Number.isFinite(running) && running >= 0
    ? Math.floor(running)
    : null;
}

export class KeepRunningOnLock {
  private blockerId: number | null = null;
  private optedIn = false;
  private runningSessions = 0;
  
  private target: BackgroundThrottlingTarget | null = null;

  constructor(private readonly powerSaveBlocker: PowerSaveBlockerLike) {}

  
  get enabled(): boolean {
    return this.optedIn;
  }

  
  get awake(): boolean {
    return this.blockerId !== null;
  }

  
  get busy(): boolean {
    return this.runningSessions > 0;
  }

  
  setEnabled(value: unknown): boolean {
    this.optedIn = value === true;
    this.sync();
    return this.optedIn;
  }

  
  setRunningSessions(count: unknown): void {
    this.runningSessions =
      typeof count === "number" && Number.isFinite(count) && count > 0
        ? Math.floor(count)
        : 0;
    this.sync();
  }

  
  applyTo(target: BackgroundThrottlingTarget | null | undefined): void {
    this.target = target ?? null;
    target?.setBackgroundThrottling(!this.live());
  }

  
  private live(): boolean {
    return this.optedIn && this.runningSessions > 0;
  }

  dispose(): void {
    this.optedIn = false;
    this.runningSessions = 0;
    this.target = null;
    this.sync();
  }

  private sync(): void {
    if (this.live()) {
      this.blockerId ??= this.powerSaveBlocker.start("prevent-app-suspension");
    } else if (this.blockerId !== null) {
      this.powerSaveBlocker.stop(this.blockerId);
      this.blockerId = null;
    }
    
    
    
    this.target?.setBackgroundThrottling(!this.live());
  }
}
