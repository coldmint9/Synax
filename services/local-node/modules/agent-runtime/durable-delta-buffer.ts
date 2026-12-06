import type { AgentRunStreamChunk } from "./contracts.js";
import { RuntimeStreamWriter } from "./runtime-stream-writer.js";



export class DurableDeltaBuffer {
  readonly writer: RuntimeStreamWriter;
  constructor(readonly sessionId: string, readonly runId: string, current: () => boolean) {
    this.writer = new RuntimeStreamWriter(sessionId, runId, current);
  }
  append(chunk: AgentRunStreamChunk): void { this.writer.write(chunk); }
  appendWithBackpressure(chunk: AgentRunStreamChunk, signal?: AbortSignal): Promise<void> {
    return this.writer.writeWithBackpressure(chunk, signal);
  }
  async flush(runId = this.runId): Promise<void> {
    if (runId !== this.runId) throw new Error("Durable buffer belongs to another run.");
    this.writer.flush();
    await this.writer.settled();
  }
  async abort(runId: string, _reason: string): Promise<void> { await this.flush(runId); }
}
