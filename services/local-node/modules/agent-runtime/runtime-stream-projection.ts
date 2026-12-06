import type { AgentRunStreamChunk } from "./contracts.js";

export function boundedStreamChunk(chunk: AgentRunStreamChunk): AgentRunStreamChunk {
  return Buffer.byteLength(JSON.stringify(chunk)) > 64 * 1024 ? projectReplayChunk(chunk) : chunk;
}


export function streamBatchGroups(chunks: AgentRunStreamChunk[]): AgentRunStreamChunk[][] {
  const groups: AgentRunStreamChunk[][] = [];
  let group: AgentRunStreamChunk[] = [];
  let bytes = 0;
  for (const chunk of chunks) {
    const size = Buffer.byteLength(JSON.stringify(boundedStreamChunk(chunk))) + 2048;
    if (size > 512 * 1024) throw new Error("Stream event exceeds the preview budget; externalize its content first.");
    if (bytes + size > 512 * 1024 && group.length) { groups.push(group); group = []; bytes = 0; }
    group.push(chunk); bytes += size;
  }
  if (group.length) groups.push(group);
  return groups;
}


export interface StreamFrame {
  chunk: AgentRunStreamChunk;
  sources: AgentRunStreamChunk[];
}


type ModelDeltaChunk = Extract<
  AgentRunStreamChunk,
  { type: "message_delta" | "thought_delta" }
>;


export const MAX_COALESCED_DELTA_BYTES = 128 * 1024;

function isModelDelta(chunk: AgentRunStreamChunk): chunk is ModelDeltaChunk {
  return chunk.type === "message_delta" || chunk.type === "thought_delta";
}

function foldedCount(chunk: ModelDeltaChunk): number {
  return chunk.coalescedCount ?? 1;
}


function foldable(preceding: AgentRunStreamChunk, chunk: AgentRunStreamChunk): boolean {
  if (!isModelDelta(preceding) || !isModelDelta(chunk)) return false;
  return (
    preceding.type === chunk.type &&
    preceding.runId === chunk.runId &&
    preceding.stepId === chunk.stepId &&
    Buffer.byteLength(preceding.delta) + Buffer.byteLength(chunk.delta) <=
      MAX_COALESCED_DELTA_BYTES
  );
}


function foldDeltas(
  first: ModelDeltaChunk,
  last: ModelDeltaChunk,
): ModelDeltaChunk {
  const folded = {
    ...first,
    delta: first.delta + last.delta,
    coalescedCount: foldedCount(first) + foldedCount(last),
  } as unknown as Record<string, unknown>;
  for (const field of ["outputTokens", "thinkingTokens"]) {
    const value = (last as unknown as Record<string, unknown>)[field];
    if (value !== undefined) folded[field] = value;
  }
  return folded as unknown as ModelDeltaChunk;
}






export function coalesceStreamDeltas(
  chunks: AgentRunStreamChunk[],
): StreamFrame[] {
  const frames: StreamFrame[] = [];
  for (const chunk of chunks) {
    const preceding = frames.at(-1);
    if (!preceding || !foldable(preceding.chunk, chunk)) {
      frames.push({ chunk, sources: [chunk] });
      continue;
    }
    preceding.chunk = foldDeltas(
      preceding.chunk as ModelDeltaChunk,
      chunk as ModelDeltaChunk,
    );
    preceding.sources.push(chunk);
  }
  return frames;
}










function replayRunMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const lease = metadata?.executionLease;
  return lease === undefined ? {} : { executionLease: lease };
}



export function projectReplayChunk(
  chunk: AgentRunStreamChunk,
): AgentRunStreamChunk {
  const value = { ...chunk } as AgentRunStreamChunk;
  const short = (text: string | null, limit = 8192) =>
    text && text.length > limit
      ? text.slice(0, limit) +
        "\n[Replay preview truncated; full content is in history]"
      : text;
  if ("run" in value && value.run)
    value.run = { ...value.run, metadata: replayRunMetadata(value.run.metadata) };
  if ("step" in value) value.step = { ...value.step, metadata: {} };
  if ("toolCall" in value)
    value.toolCall = {
      ...value.toolCall,
      inputRef: null,
      outputRef: null,
      inputSummary: short(value.toolCall.inputSummary, 2048)!,
      outputSummary: short(value.toolCall.outputSummary, 2048),
    };
  if ("message" in value && value.message)
    value.message = {
      ...value.message,
      content: short(value.message.content)!,
      metadata: {
        source: value.message.metadata.source,
        purpose: value.message.metadata.purpose,
        replayPreview: true,
      },
      contentParts: value.message.contentParts?.filter(
        (part) => part.type !== "text",
      ),
    };
  if ("event" in value && value.event)
    value.event = {
      ...value.event,
      summary: short(value.event.summary, 1024)!,
      payload:
        JSON.stringify(value.event.payload).length <= 8192
          ? value.event.payload
          : { replayPreview: true },
    };
  return value;
}
