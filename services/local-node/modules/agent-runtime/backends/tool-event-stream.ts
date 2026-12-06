import type { AgentRunStreamChunk } from "../contracts.js";
import type { RustAgentLoopEvent } from "../rust-agent-loop-client.js";



export const PARALLEL_READ_TOOLS = new Set(["rg", "grep.search", "file.glob", "file.read", "file.list", "diff.read"]);
const MERGE_READ_TOOLS = new Set(['git.merge.worker.read', 'git.merge.worker.packet']);


export const PARALLEL_DELEGATE_TOOLS = new Set(["subagent.delegate"]);

export const WORKER_PORTABLE_TOOLS = new Set([...PARALLEL_READ_TOOLS, "file.write", "file.edit", "file.multi_edit", "file.delete", "context.read"]);




export const isDefaultSharedTool = (event: RustAgentLoopEvent): boolean => {
  const toolName = event.toolName ?? "";
  return PARALLEL_READ_TOOLS.has(toolName)
    || MERGE_READ_TOOLS.has(toolName)
    || PARALLEL_DELEGATE_TOOLS.has(toolName);
};











export async function* toolEventStream(source: AsyncGenerator<RustAgentLoopEvent>, options: {
  execute: (event: RustAgentLoopEvent, emit: (chunk: AgentRunStreamChunk) => void) => Promise<void>;
  shouldStop: () => boolean;
  abort: () => void;
  concurrency?: number;
  progress?: { through: number };
  canParallel?: (event: RustAgentLoopEvent) => boolean;
  
  isShared?: (event: RustAgentLoopEvent) => boolean;
}): AsyncGenerator<{ event: RustAgentLoopEvent } | { chunk: AgentRunStreamChunk }> {
  const limit = options.concurrency ?? 4;
  const active = new Set<Promise<void>>();
  const inFlight = new Set<number>();
  let consumed = options.progress?.through ?? 0;
  const acknowledge = () => { if (options.progress) options.progress.through = inFlight.size ? Math.min(consumed, ...[...inFlight].map(n => n - 1)) : consumed; };
  const chunks: AgentRunStreamChunk[] = [];
  let wake: (() => void) | undefined;
  let failure: unknown;
  let ended = false;
  
  let readers = 0;
  let writerRunning = false;
  
  const readsWaiting: RustAgentLoopEvent[] = [];
  const writesWaiting: RustAgentLoopEvent[] = [];
  let next: Promise<{ result: IteratorResult<RustAgentLoopEvent> } | { error: unknown }> | undefined;
  const emit = (chunk: AgentRunStreamChunk) => {
    if (chunk.type === "tool_call") {
      const index = chunks.findIndex(item => item.type === "tool_call" && item.toolCall.id === chunk.toolCall.id);
      if (index >= 0) chunks[index] = chunk; else chunks.push(chunk);
    } else chunks.push(chunk);
    wake?.();
  };
  const canStartRead = () => !writerRunning && writesWaiting.length === 0;
  const launch = (event: RustAgentLoopEvent, read: boolean) => {
    if (read) readers += 1; else writerRunning = true;
    if (event.sequence) inFlight.add(event.sequence);
    const job = options.execute(event, emit).catch(error => { failure = error; }).finally(() => {
      if (event.sequence) inFlight.delete(event.sequence);
      acknowledge();
      active.delete(job);
      if (read) readers -= 1; else writerRunning = false;
      wake?.();
    });
    active.add(job);
  };
  

  const admit = () => {
    if (canStartRead()) {
      while (readsWaiting.length && active.size < limit) launch(readsWaiting.shift()!, true);
    }
    if (!writerRunning && readers === 0 && writesWaiting.length) launch(writesWaiting.shift()!, false);
  };
  try {
    for (;;) {
      if (failure) throw failure;
      if (chunks.length) { yield { chunk: chunks.shift()! }; continue; }
      
      if (options.shouldStop() && active.size === 0) return;
      if (!options.shouldStop()) admit();
      if (ended && active.size === 0 && readsWaiting.length === 0 && writesWaiting.length === 0) return;
      if (!ended && !options.shouldStop() && !next && active.size < limit && readsWaiting.length === 0 && writesWaiting.length === 0) {
        next = source.next().then(result => ({ result }), error => ({ error }));
      }
      const changed = new Promise<null>(resolve => { wake = () => resolve(null); });
      const ready = await (next ? Promise.race([next, changed]) : changed);
      wake = undefined;
      if (!ready) continue;
      next = undefined;
      if ("error" in ready) throw ready.error;
      if (ready.result.done) { ended = true; continue; }
      const event = ready.result.value;
      consumed = event.sequence ?? consumed;
      if (event.type !== "tool-call") { yield { event }; acknowledge(); continue; }
      const shared = (options.isShared?.(event) ?? isDefaultSharedTool(event)) &&
        (options.canParallel?.(event) ?? true);
      acknowledge();
      if (shared) {
        if (canStartRead() && active.size < limit) launch(event, true);
        else readsWaiting.push(event);
      } else {
        writesWaiting.push(event);
        admit();
      }
    }
  } finally {
    options.abort();
    await Promise.all(active);
    await next;
    await source.return(undefined as never);
  }
}
