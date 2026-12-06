export const CODE_LIMITS = Object.freeze({
  queueTimeoutMs: 30_000,
  timeoutMs: 15_000,
  memoryBytes: 32 * 1024 * 1024,
  maxCodeBytes: 32_000,
  maxCalls: 32,
  maxConcurrentCalls: 4,
  maxInputBytes: 32_000,
  maxToolResultBytes: 256_000,
  
  maxOutputBytes: 1_000_000,
  maxLogBytes: 4_000,
});

export const CODE_WORKER_CAPACITY = Object.freeze({ active: 2, waiting: 16 });

export const CODE_CELL_LIMITS = Object.freeze({
  perSession: 2,
  total: 4,
  
  ttlMs: 120_000,
  
  waitMs: 20_000,
  
  settledTtlMs: 60_000,
});
export const CODE_WORKER_REUSE = Object.freeze({
  
  idle: CODE_WORKER_CAPACITY.active,
  idleTimeoutMs: 15_000,
  maxUses: 128,
  
  maxWasmBytes: 16 * 1024 * 1024,
});
export const CODE_INLINE_BYTES = 16_000;
export type CodeLimits = { [K in keyof typeof CODE_LIMITS]: number };
export type CodeStatus =
  | "completed"
  | "failed"
  | "timed_out"
  
  | "yielded"
  | "cancelled"
  | "denied"
  | "unavailable";
export interface CodeResult {
  status: CodeStatus;
  value?: unknown;
  error?: string;
  stdout: string;
  truncated: boolean;
  
  queueWaitMs: number;
  durationMs: number;
  
  cellId?: string;
  
  elapsedMs?: number;
}
export interface ExecuteCodeInput {
  code: string;
  signal?: AbortSignal;
  
  sessionId?: string;
  
  toolCallId?: string;
  

  allowYield?: boolean;
  callTool: (
    toolId: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>;
  
  canParallelTool?: (toolId: string) => boolean;
  

  limits?: Partial<CodeLimits>;
}
