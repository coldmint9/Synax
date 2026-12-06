import { CODE_CELL_LIMITS, type CodeResult } from "./contracts.js";













export interface CodeCell {
  
  readonly id: string;
  readonly sessionId: string;
  readonly toolCallId?: string;
  readonly startedAt: number;
  readonly expiresAt: number;
  
  readonly done: Promise<CodeResult>;
  
  bindCancel(cancel: (reason: string) => void): void;
  cancel(reason: string): void;
}

interface Entry extends CodeCell {
  resolve: (result: CodeResult) => void;
  cancelHook?: (reason: string) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface CellWaitRunning {
  state: "running";
  cellId: string;
  elapsedMs: number;
}

export class CodeCellRegistry {
  private readonly cells = new Map<string, Entry>();
  private readonly settled = new Map<
    string,
    { sessionId: string; result: CodeResult; expiresAt: number }
  >();
  private sequence = 0;

  snapshot() {
    return { cells: this.cells.size, settled: this.settled.size };
  }

  
  register(input: { sessionId: string; toolCallId?: string }): CodeCell | undefined {
    if (this.cells.size >= CODE_CELL_LIMITS.total) return undefined;
    let forSession = 0;
    for (const entry of this.cells.values())
      if (entry.sessionId === input.sessionId) forSession += 1;
    if (forSession >= CODE_CELL_LIMITS.perSession) return undefined;
    const startedAt = Date.now();
    const id = `cell-${(++this.sequence).toString(36)}-${startedAt.toString(36)}`;
    let resolve!: (result: CodeResult) => void;
    const done = new Promise<CodeResult>((settle) => {
      resolve = settle;
    });
    const entry: Entry = {
      id,
      sessionId: input.sessionId,
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
      startedAt,
      expiresAt: startedAt + CODE_CELL_LIMITS.ttlMs,
      done,
      resolve,
      bindCancel: (hook) => {
        entry.cancelHook = hook;
      },
      cancel: (reason) => entry.cancelHook?.(reason),
      timer: undefined as unknown as ReturnType<typeof setTimeout>,
    };
    entry.timer = setTimeout(
      () => entry.cancel(`Cell ${id} exceeded its ${CODE_CELL_LIMITS.ttlMs}ms budget.`),
      CODE_CELL_LIMITS.ttlMs,
    );
    entry.timer.unref?.();
    this.cells.set(id, entry);
    return entry;
  }

  
  settle(cell: CodeCell, result: CodeResult): void {
    const entry = this.cells.get(cell.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.cells.delete(entry.id);
    this.settled.set(entry.id, {
      sessionId: entry.sessionId,
      result,
      expiresAt: Date.now() + CODE_CELL_LIMITS.settledTtlMs,
    });
    const now = Date.now();
    for (const [id, value] of this.settled)
      if (value.expiresAt <= now) this.settled.delete(id);
    entry.resolve(result);
  }

  




  async wait(
    sessionId: string,
    cellId: string,
    waitMs: number = CODE_CELL_LIMITS.waitMs,
  ): Promise<CodeResult | CellWaitRunning> {
    const cached = this.settled.get(cellId);
    if (cached) {
      if (cached.sessionId !== sessionId)
        throw new Error("That Code Mode cell belongs to another session.");
      return cached.result;
    }
    const entry = this.cells.get(cellId);
    if (entry && entry.sessionId !== sessionId)
      throw new Error("That Code Mode cell belongs to another session.");
    if (!entry)
      throw new Error(
        "Unknown Code Mode cell. Cells expire; run the program again instead of replaying it.",
      );
    const budget = Math.max(
      1,
      Math.min(waitMs, CODE_CELL_LIMITS.waitMs, entry.expiresAt - Date.now()),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), budget);
      timer.unref?.();
    });
    const outcome = await Promise.race([entry.done, timeout]);
    if (timer) clearTimeout(timer);
    if (outcome) return outcome;
    return {
      state: "running",
      cellId,
      elapsedMs: Date.now() - entry.startedAt,
    };
  }

  
  disposeSession(sessionId: string): void {
    for (const entry of [...this.cells.values()])
      if (entry.sessionId === sessionId) entry.cancel("The session ended.");
    for (const [id, value] of this.settled)
      if (value.sessionId === sessionId) this.settled.delete(id);
  }

}

export const codeCells = new CodeCellRegistry();
