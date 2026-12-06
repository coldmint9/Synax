import type { LeaseOwner, TerminalSessionState } from "../../../../../packages/contracts/terminal-session.js";
import { AgentRuntimeError } from "../../agent-runtime/runtime-errors.js";
import type {
  TerminalEvent,
  TerminalFrame,
  TerminalInfo,
  TerminalReadLimit,
  TerminalReadResult,
  WaitResult,
  WaitUntil,
} from "../../../infrastructure/terminals/terminal-manager.js";
import type { TerminalUseManager } from "../session-service.js";

const DEFAULT_LIMIT: TerminalReadLimit = { lines: 200, bytes: 64 * 1024 };


export class FakeTerminal {
  sequence = 0;
  readonly frames: TerminalFrame[] = [];
  readonly listeners = new Set<(event: TerminalEvent) => void>();
  readonly inputs = new Map<string, string>();
  lastOutputAt = Date.now();
  exited = false;
  exitCode: number | null = null;
  
  onWrite: (data: string, terminal: FakeTerminal) => void = (data, terminal) =>
    setTimeout(() => terminal.emit(`${data.replace(/\n$/, "")}\r\n`), 5);
  info!: TerminalInfo;

  get state(): TerminalSessionState {
    return this.exited ? "exited" : "live";
  }

  emit(data: string): void {
    const frame = { sequence: ++this.sequence, data };
    this.frames.push(frame);
    this.lastOutputAt = Date.now();
    for (const listener of this.listeners) listener({ type: "output", frame });
  }

  exit(code: number | null = 0): void {
    this.exited = true;
    this.exitCode = code;
    this.info = { ...this.info, state: "closed", exitCode: code, endedAt: new Date().toISOString() };
    for (const listener of this.listeners) listener({ type: "state", terminal: { ...this.info } });
  }

  
  read(after: number, limit: TerminalReadLimit = DEFAULT_LIMIT): TerminalReadResult {
    const frames = this.frames.filter((frame) => frame.sequence > after);
    let text = "";
    let cursor = after;
    let truncated = false;
    for (const frame of frames) {
      const next = text + frame.data;
      if (text && (Buffer.byteLength(next) > limit.bytes || next.split(/\r?\n/).length > limit.lines)) {
        truncated = true;
        break;
      }
      text = next;
      cursor = frame.sequence;
    }
    let bounded = text;
    if (Buffer.byteLength(bounded) > limit.bytes) {
      bounded = Buffer.from(bounded).subarray(-limit.bytes).toString("utf8");
      truncated = true;
    }
    const lines = bounded.split(/\r?\n/);
    if (lines[lines.length - 1] === "") lines.pop();
    let tail = lines;
    if (tail.length > limit.lines) {
      tail = lines.slice(-limit.lines);
      truncated = true;
    }
    return { lines: tail, cursor, truncated };
  }

  waitFor(until: WaitUntil, timeoutMs: number): Promise<WaitResult> {
    const pattern = "pattern" in until ? new RegExp(until.pattern) : undefined;
    const idleMs = () => Date.now() - this.lastOutputAt;
    const result = (matched: boolean, state: TerminalSessionState = this.state, output?: string): WaitResult => ({
      matched,
      state,
      idleMs: idleMs(),
      cursor: this.sequence,
      ...(output !== undefined ? { output } : {}),
    });
    const ended = () => this.exited;
    if ("exit" in until && ended()) return Promise.resolve(result(true));
    if ("idleMs" in until && idleMs() >= until.idleMs) return Promise.resolve(result(true, "idle"));
    return new Promise<WaitResult>((resolve) => {
      let output = "";
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe = () => {};
      const done = (value: WaitResult) => {
        clearTimeout(deadline);
        clearTimeout(idleTimer);
        unsubscribe();
        resolve(value);
      };
      const armIdle = (delay: number) => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => done(result(true, "idle")), Math.max(0, delay));
      };
      const deadline = setTimeout(() => done(result(false, undefined, pattern ? output : undefined)), Math.max(0, timeoutMs));
      
      if (timeoutMs <= 0 && !("idleMs" in until) && !pattern) queueMicrotask(() => done(result(false)));
      const listener = (event: TerminalEvent) => {
        if (event.type === "output") {
          if ("idleMs" in until) armIdle(until.idleMs);
          if (pattern) {
            output = (output + event.frame.data).slice(-64 * 1024);
            if (pattern.test(output)) done(result(true, undefined, output));
          }
        } else if ("exit" in until && ended()) done(result(true));
      };
      unsubscribe = () => this.listeners.delete(listener);
      this.listeners.add(listener);
      if ("idleMs" in until) armIdle(until.idleMs - idleMs());
    });
  }
}

export interface FakeCreateInput {
  projectId: string;
  rootId: string;
  ownerSessionId?: string;
  cwd: string;
  kind: "terminal" | "service";
  title: string;
  command?: string;
  env?: NodeJS.ProcessEnv;
  cols?: number;
  rows?: number;
  shell?: string;
  shellArgs?: string[];
  requestKey?: string;
  stdin?: string;
}


export class FakeTerminalManager implements TerminalUseManager {
  readonly terminals = new Map<string, FakeTerminal>();
  readonly leases = new Map<string, { owner: LeaseOwner; since: string }>();
  readonly created: FakeCreateInput[] = [];
  readonly stopped: string[] = [];
  readonly removed: string[] = [];
  createError: Error | undefined;
  private counter = 0;

  
  seed(info: Partial<TerminalInfo> = {}): FakeTerminal {
    const id = info.id ?? `pty_${++this.counter}`;
    const terminal = new FakeTerminal();
    terminal.info = {
      id,
      projectId: "p1",
      rootId: "p1",
      ownerSessionId: null,
      kind: "terminal",
      title: "seeded",
      cwd: "/tmp",
      shell: "/bin/sh",
      command: null,
      pid: 4242,
      state: "active",
      exitCode: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      cols: 100,
      rows: 30,
      ...info,
    };
    this.terminals.set(id, terminal);
    return terminal;
  }

  create(input: FakeCreateInput): Promise<TerminalInfo> {
    if (this.createError) throw this.createError;
    const existing = [...this.terminals.values()].find(
      (terminal) => terminal.info.projectId === input.projectId && terminal.info.requestKey === input.requestKey,
    );
    if (existing) return Promise.resolve({ ...existing.info });
    const terminal = this.seed({
      projectId: input.projectId,
      rootId: input.rootId,
      ownerSessionId: input.ownerSessionId ?? null,
      cwd: input.cwd,
      kind: input.kind,
      title: input.title,
      shell: input.shell ?? "/bin/sh",
      requestKey: input.requestKey,
    });
    this.created.push(input);
    return Promise.resolve({ ...terminal.info });
  }

  get(id: string): TerminalInfo {
    const terminal = this.terminals.get(id);
    if (!terminal) throw new AgentRuntimeError("Terminal not found.", "TERMINAL_ERROR", 404);
    return { ...terminal.info };
  }

  read(id: string, after: number, limit?: TerminalReadLimit): TerminalReadResult {
    return this.get(id) && this.terminals.get(id)!.read(after, limit);
  }

  waitFor(id: string, until: WaitUntil, timeoutMs: number): Promise<WaitResult> {
    this.get(id);
    return this.terminals.get(id)!.waitFor(until, timeoutMs);
  }

  write(id: string, data: string, requestId: string, binary = false, actor: "human" | "agent" = "agent"): void {
    const terminal = this.terminals.get(id);
    if (!terminal || terminal.exited) throw new AgentRuntimeError("This terminal has ended. Open a new terminal.", "TERMINAL_ERROR", 409);
    if (!data || !/^[\w:-]{8,128}$/.test(requestId)) throw new AgentRuntimeError("Invalid terminal input.", "TERMINAL_ERROR", 400);
    if (actor === "human") this.setLeaseOwner(id, "human");
    else if (this.leases.get(id)?.owner === "human")
      throw new AgentRuntimeError("A person is typing in this terminal.", "LEASE_HELD_BY_HUMAN", 409);
    terminal.inputs.set(requestId, `${binary}:${data}`);
    terminal.onWrite(data, terminal);
  }

  resize(id: string, cols: number, rows: number): void {
    const terminal = this.terminals.get(id);
    if (!terminal) return;
    terminal.info = { ...terminal.info, cols, rows };
  }

  stop(id: string): Promise<void> {
    this.stopped.push(id);
    const terminal = this.terminals.get(id);
    if (terminal && !terminal.exited) terminal.exit(0);
    return Promise.resolve();
  }

  setLeaseOwner(id: string, owner: LeaseOwner): void {
    this.get(id);
    if (this.leases.get(id)?.owner === owner) return;
    this.leases.set(id, { owner, since: new Date().toISOString() });
  }

  leaseOf(id: string): { owner: LeaseOwner; since: string } | null {
    const lease = this.leases.get(id);
    return lease ? { ...lease } : null;
  }

  
  async remove(id: string): Promise<void> {
    this.removed.push(id);
    this.terminals.delete(id);
    this.leases.delete(id);
  }

  snapshot(id: string): { sequence: number; data: string } {
    const terminal = this.terminals.get(id);
    return { sequence: terminal?.sequence ?? 0, data: terminal?.frames.map((frame) => frame.data).join("") ?? "" };
  }
}
