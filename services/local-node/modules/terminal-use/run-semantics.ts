import { randomBytes, randomUUID } from "node:crypto";
import type { terminalManager, TerminalReadLimit, WaitUntil } from "../../infrastructure/terminals/terminal-manager.js";


export type RunManager = Pick<typeof terminalManager, "write" | "waitFor" | "read" | "snapshot">;
export type { TerminalReadLimit, WaitUntil } from "../../infrastructure/terminals/terminal-manager.js";


export const MAX_OUTPUT_BYTES = 16 * 1024;

export const DEFAULT_INTERACTIVE_IDLE_MS = 600;
export const DEFAULT_RUN_TIMEOUT_MS = 30_000;
export const RUN_TIMEOUT_LIMITS = { min: 1_000, max: 300_000 } as const;

export const SETTLE = { quietMs: 60, maxMs: 1_500 } as const;
const READ_LIMIT: TerminalReadLimit = { lines: 500, bytes: 64 * 1024 };

export type RunEvidence = "sentinel" | "idle" | "pattern";

export interface RunOptions {
  
  timeoutMs?: number;
  
  idleMs?: number;
  
  expect?: { pattern?: string; idleMs?: number };
  
  signal?: AbortSignal;
  requestId?: string;
}

export interface RunResult {
  exitCode: number | null;
  evidence: RunEvidence;
  output: string;
  truncated: boolean;
  timedOut: boolean;
  interrupted: boolean;
  durationMs: number;
  cursor: number;
  note?: string;
}

export interface RunTarget {
  terminalId: string;
  
  sentinel: boolean;
}


export const ABORTED = Symbol("aborted");


export function newSentinelToken(): string {
  return randomBytes(8).toString("hex");
}

function checkedToken(token: string): string {
  if (!/^[0-9a-f]{16}$/.test(token)) throw new Error("Invalid sentinel token.");
  return token;
}






export function sentinelPattern(token: string): RegExp {
  return new RegExp(`\\x1e${checkedToken(token)}:(\\d+)\\x1e`);
}






function markerText(token: string): string {
  return `\x1e${checkedToken(token)}:B\x1e`;
}


const NEEDS_EVAL = /[\r\t'"\\#&|;<>()`$]/;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;






export function escapeForPrintfB(command: string): string {
  let out = "";
  for (const ch of command) {
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case "'":
        out += "\\047";
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      default:
        if (CONTROL.test(ch)) out += `\\0${ch.charCodeAt(0).toString(8).padStart(3, "0")}`;
        else out += ch;
    }
  }
  return out;
}









export function frameCommand(command: string, token: string): string {
  const body =
    NEEDS_EVAL.test(command) || CONTROL.test(command)
      ? `eval "$(printf '%b' '${escapeForPrintfB(command)}')"`
      : command;
  return `printf '\\036%s:B\\036\\n' ${token}; ${body}; printf '\\036%s:%d\\036\\n' ${token} $?`;
}








export function stripTerminalEscapes(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\x1b") {
      const next = text[i + 1];
      if (next === "[") {
        let j = i + 2;
        while (j < text.length && !/[\x40-\x7e]/.test(text[j])) j += 1;
        i = j + 1;
      } else if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
        let j = i + 2;
        while (j < text.length && text[j] !== "\x07" && !(text[j] === "\x1b" && text[j + 1] === "\\")) j += 1;
        i = text[j] === "\x1b" ? j + 2 : j + 1;
      } else i += 2;
      continue;
    }
    if (ch === "\n" || ch === "\t" || (ch >= " " && ch !== "\x7f")) out += ch;
    i += 1;
  }
  return out;
}

function trimBlankLines(text: string): string {
  return text.replace(/^\n+/, "").replace(/\n+$/, "");
}











export function stripRunOutput(raw: string, token?: string, typed?: string): string {
  let text = raw;
  if (token) {
    const sentinel = sentinelPattern(token).exec(text);
    if (sentinel) text = text.slice(0, sentinel.index);
    const at = text.indexOf(markerText(token));
    if (at >= 0) {
      const eol = text.indexOf("\n", at);
      return trimBlankLines(stripTerminalEscapes(text.slice(eol < 0 ? text.length : eol + 1)));
    }
  }
  const plain = stripTerminalEscapes(text);
  if (typed && plain.startsWith(typed)) {
    const eol = plain.indexOf("\n", typed.length);
    if (eol < 0 || plain.slice(typed.length, eol).trim() === "") return trimBlankLines(eol < 0 ? "" : plain.slice(eol + 1));
  }
  return trimBlankLines(plain);
}


export function capOutput(text: string): { output: string; truncated: boolean } {
  const bytes = Buffer.byteLength(text);
  if (bytes <= MAX_OUTPUT_BYTES) return { output: text, truncated: false };
  const head = Buffer.from(text).subarray(bytes - MAX_OUTPUT_BYTES, bytes - MAX_OUTPUT_BYTES + 4);
  let offset = 0;
  while (offset < head.length && head[offset] >= 0x80 && head[offset] < 0xc0) offset += 1;
  return {
    output: Buffer.from(text).subarray(bytes - MAX_OUTPUT_BYTES + offset).toString("utf8"),
    truncated: true,
  };
}

export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | typeof ABORTED> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(ABORTED);
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(ABORTED);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}


async function settle(manager: RunManager, id: string, signal?: AbortSignal): Promise<typeof ABORTED | undefined> {
  const result = await abortable(manager.waitFor(id, { idleMs: SETTLE.quietMs }, SETTLE.maxMs), signal);
  return result === ABORTED ? ABORTED : undefined;
}

function ended(waited: { state: string }): boolean {
  return waited.state === "exited" || waited.state === "unconfirmed";
}








function exitFromWait(waited: { matched: boolean; output?: string }, sentinel: RegExp): RegExpExecArray | null {
  if (!waited.matched || waited.output === undefined) return null;
  return sentinel.exec(waited.output);
}











export async function runCommand(
  manager: RunManager,
  target: RunTarget,
  command: string,
  options: RunOptions = {},
): Promise<RunResult> {
  const started = Date.now();
  const timeoutMs = Math.min(RUN_TIMEOUT_LIMITS.max, Math.max(RUN_TIMEOUT_LIMITS.min, options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS));
  const { signal } = options;
  const requestId = options.requestId ?? randomUUID();
  const expect = options.expect;

  const finish = (read: ReturnType<RunManager["read"]>, body: Omit<RunResult, "truncated" | "durationMs" | "cursor">): RunResult => {
    const capped = capOutput(body.output);
    return {
      ...body,
      output: capped.output,
      truncated: capped.truncated || read.truncated,
      durationMs: Date.now() - started,
      cursor: read.cursor,
    };
  };

  if ((await settle(manager, target.terminalId, signal)) === ABORTED) {
    const snapshot = manager.snapshot(target.terminalId);
    return {
      exitCode: null, evidence: target.sentinel ? "sentinel" : "idle", output: "", truncated: false,
      timedOut: false, interrupted: true, durationMs: Date.now() - started, cursor: snapshot.sequence,
      note: "Interrupted before the command was sent.",
    };
  }
  const before = manager.snapshot(target.terminalId).sequence;
  let until: WaitUntil;
  let written: string;
  if (target.sentinel) {
    const token = newSentinelToken();
    written = frameCommand(command, token);
    manager.write(target.terminalId, `${written}\n`, requestId, false, "agent");
    const sentinel = sentinelPattern(token);
    until = expect?.pattern ? { pattern: expect.pattern } : expect?.idleMs !== undefined ? { idleMs: expect.idleMs } : { pattern: sentinel.source };
    const waited = await abortable(
      Promise.race([manager.waitFor(target.terminalId, until, timeoutMs), manager.waitFor(target.terminalId, { exit: true }, timeoutMs)]),
      signal,
    );
    const read = manager.read(target.terminalId, before, READ_LIMIT);
    const raw = read.lines.join("\n");
    const output = stripRunOutput(raw, token);
    if (waited === ABORTED)
      return finish(read, { exitCode: null, evidence: "sentinel", output, timedOut: false, interrupted: true, note: "Interrupted; the command may have been cut short and its exit code is unavailable." });
    const match = sentinel.exec(raw) ?? exitFromWait(waited, sentinel);
    if (match) return finish(read, { exitCode: Number(match[1]), evidence: "sentinel", output, timedOut: false, interrupted: false });
    if (expect && waited.matched && !ended(waited))
      return finish(read, { exitCode: null, evidence: "pattern" in until ? "pattern" : "idle", output, timedOut: false, interrupted: false, note: "Completed on the requested expectation; no exit sentinel was seen, so the exit code is unavailable." });
    if (ended(waited))
      return finish(read, { exitCode: null, evidence: "sentinel", output, timedOut: false, interrupted: false, note: "The session ended before the exit sentinel; the exit code is unavailable." });
    return finish(read, { exitCode: null, evidence: "sentinel", output, timedOut: true, interrupted: false, note: `No exit sentinel within ${timeoutMs} ms. The command may still be running: read again, or interrupt it.` });
  }

  written = command;
  manager.write(target.terminalId, `${command}\n`, requestId, false, "agent");
  const idleMs = expect?.idleMs ?? options.idleMs ?? DEFAULT_INTERACTIVE_IDLE_MS;
  until = expect?.pattern ? { pattern: expect.pattern } : { idleMs };
  const waited = await abortable(
    Promise.race([manager.waitFor(target.terminalId, until, timeoutMs), manager.waitFor(target.terminalId, { exit: true }, timeoutMs)]),
    signal,
  );
  const read = manager.read(target.terminalId, before, READ_LIMIT);
  const output = stripRunOutput(read.lines.join("\n"), undefined, written);
  const evidence: RunEvidence = expect?.pattern ? "pattern" : "idle";
  const base = { exitCode: null, evidence, output, interrupted: false };
  if (waited === ABORTED)
    return finish(read, { ...base, timedOut: false, interrupted: true, note: "Interrupted; the exit code is unavailable." });
  const unavailable = "This session cannot report an exit code (interactive program, no shell sentinel).";
  if (ended(waited))
    return finish(read, { ...base, timedOut: false, note: `${unavailable} The program exited.` });
  if (!waited.matched)
    return finish(read, { ...base, timedOut: true, note: `${unavailable} No completion within ${timeoutMs} ms.` });
  return finish(read, { ...base, timedOut: false, note: `${unavailable} Completion was detected by ${evidence}.` });
}
