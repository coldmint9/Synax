import { EventEmitter } from "node:events";
import type { FlowLiveEvent } from "../../../../packages/contracts/flow.js";
import type { FlowAppendSignal, FlowSignals } from "./flow-ports.js";


export class FlowSignalBus implements FlowSignals {
  private readonly emitter = new EventEmitter();
  constructor() {
    this.emitter.setMaxListeners(0);
  }
  onDirectoryChange(listener: (projectId: string) => void): () => void {
    this.emitter.on("directory", listener);
    return () => this.emitter.off("directory", listener);
  }
  emitDirectoryChange(projectId: string): void {
    this.emitter.emit("directory", projectId);
  }
  onAppend(listener: (signal: FlowAppendSignal) => void): () => void {
    this.emitter.on("append", listener);
    return () => this.emitter.off("append", listener);
  }
  emitAppend(signal: FlowAppendSignal): void {
    this.emitter.emit("append", signal);
  }
  onLive(listener: (event: FlowLiveEvent) => void): () => void {
    this.emitter.on("live", listener);
    return () => this.emitter.off("live", listener);
  }
  emitLive(event: FlowLiveEvent): void {
    this.emitter.emit("live", event);
  }
}
