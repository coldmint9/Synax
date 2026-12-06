import { postParentMessage } from "../../infrastructure/runtime/parent-channel.js";
import { runtimeBus, type RuntimeBusEvent } from "./runtime-bus.js";






export const RUNTIME_ACTIVITY_MESSAGE = "synax:runtime-activity";


const RUNNING_STATUS = "running";






export class RuntimeActivityObserver {
  private running = new Set<string>();
  private published: number | null = null;
  private unsubscribe: (() => void) | null = null;

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = runtimeBus.subscribe((event) => this.observe(event));
    this.publish();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.running.clear();
    this.published = null;
  }

  private observe(event: RuntimeBusEvent): void {
    if (event.type === "session_deleted") {
      if (this.running.delete(event.sessionId)) this.publish();
      return;
    }
    if (event.type !== "session_changed") return;
    const status = event.patch?.status;
    if (typeof status !== "string") return;
    const wasRunning = this.running.has(event.sessionId);
    const running = status === RUNNING_STATUS;
    if (running === wasRunning) return;
    if (running) this.running.add(event.sessionId);
    else this.running.delete(event.sessionId);
    this.publish();
  }

  private publish(): void {
    const running = this.running.size;
    if (running === this.published) return;
    this.published = running;
    postParentMessage({ type: RUNTIME_ACTIVITY_MESSAGE, payload: { running } });
  }
}

export const runtimeActivityObserver = new RuntimeActivityObserver();
