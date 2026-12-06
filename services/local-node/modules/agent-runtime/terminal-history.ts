











export const TERMINAL_OUTPUT_TAIL_LIMIT = 4 * 1024;

export const TERMINAL_TRUNCATION_MARKER = "…";

const MEMO_LIMIT = 256;


export function capTerminalOutputTail(outputTail: string, limit = TERMINAL_OUTPUT_TAIL_LIMIT): string {
  if (!outputTail || outputTail.length <= limit) return outputTail;
  
  let start = outputTail.length - limit;
  const code = outputTail.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  return TERMINAL_TRUNCATION_MARKER + outputTail.slice(start);
}


export function terminalWriteKey(terminal: Record<string, unknown>, outputSequence: number): string {
  return [terminal["state"], terminal["endedAt"] ?? "active", outputSequence].join("|");
}

export interface TerminalWriteMemo {
  
  repeated(projectId: string, terminalId: string, key: string): boolean;
  
  remember(projectId: string, terminalId: string, key: string): void;
  readonly size: number;
}





export function createTerminalWriteMemo(limit = MEMO_LIMIT): TerminalWriteMemo {
  const last = new Map<string, string>();
  const slot = (projectId: string, terminalId: string) => `${projectId}\u0000${terminalId}`;
  return {
    repeated(projectId, terminalId, key) {
      return last.get(slot(projectId, terminalId)) === key;
    },
    remember(projectId, terminalId, key) {
      const entry = slot(projectId, terminalId);
      if (!last.has(entry) && last.size >= limit) last.delete(last.keys().next().value!);
      last.set(entry, key);
    },
    get size() {
      return last.size;
    },
  };
}


export const terminalWriteMemo = createTerminalWriteMemo();
