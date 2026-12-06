








import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import type {
  ToolCall,
  ToolEvent,
  ToolProvider,
  ToolProviderContext,
  ToolResultEvent,
  ToolSessionScope,
} from "../../../protocol.js";

export function makeWorkspace(prefix = "synax-workspace-provider-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function removeWorkspace(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}

let sequence = 0;

export interface TestContextOptions {
  sessionId: string;
  workspaceRoot: string;
  readOnly?: boolean;
  unrestricted?: boolean;
  signal?: AbortSignal;
  onProgress?: (update: unknown) => void;
}

export function testContext(options: TestContextOptions): ToolProviderContext {
  const deadlineMs = 60_000;
  return {
    requestId: `req-${++sequence}`,
    sessionId: options.sessionId,
    runId: "run_test",
    callId: `call-${sequence}`,
    workspaceRoot: options.workspaceRoot,
    readOnly: options.readOnly === true,
    unrestricted: options.unrestricted === true,
    deadlineMs,
    deadline: Date.now() + deadlineMs,
    signal: options.signal ?? new AbortController().signal,
    metadata: {},
    progress: (update) => options.onProgress?.(update),
    emitProgress: (update) => options.onProgress?.(update),
  };
}

export function testCall(
  tool: string,
  input: unknown,
  context: ToolProviderContext,
): ToolCall {
  return {
    requestId: context.requestId,
    sessionId: context.sessionId,
    runId: context.runId,
    callId: context.callId,
    tool,
    input,
    metadata: {},
  };
}

export function sessionScope(
  sessionId: string,
  workspaceRoot: string,
  readOnly = false,
  unrestricted = false,
): ToolSessionScope {
  return {
    sessionId,
    workspaceRoot,
    readOnly,
    unrestricted,
    limits: {
      maxConcurrentCalls: 4,
      maxInputBytes: 8 * 1024 * 1024,
      deadlineMs: 60_000,
    },
  };
}

export async function openSession(
  provider: ToolProvider,
  sessionId: string,
  workspaceRoot: string,
  options: { readOnly?: boolean; unrestricted?: boolean } = {},
): Promise<void> {
  await provider.openSession?.(
    sessionScope(
      sessionId,
      workspaceRoot,
      options.readOnly,
      options.unrestricted,
    ),
  );
}

export async function collect(
  stream: AsyncIterable<ToolEvent>,
): Promise<ToolEvent[]> {
  const events: ToolEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}


export function terminalResult(events: readonly ToolEvent[]): ToolResultEvent {
  const terminal = events.at(-1);
  if (!terminal || terminal.type !== "result") {
    throw new Error(
      `expected a terminal result, got ${terminal ? terminal.type : "no events"}`,
    );
  }
  return terminal;
}


export function executionOf(events: readonly ToolEvent[]): {
  outcome?: "failed" | "denied" | "blocked";
  result: unknown;
  displaySummary: string;
  artifacts: unknown[];
} {
  const terminal = terminalResult(events);
  expect(terminal.isError).toBe(
    terminal.result !== null &&
      typeof terminal.result === "object" &&
      ["failed", "denied"].includes(
        String((terminal.result as { outcome?: unknown }).outcome),
      ),
  );
  return terminal.result as {
    outcome?: "failed" | "denied" | "blocked";
    result: unknown;
    displaySummary: string;
    artifacts: unknown[];
  };
}


export function errorOf(events: readonly ToolEvent[]): {
  code: string;
  message: string;
} {
  const terminal = events.at(-1);
  if (!terminal || terminal.type !== "error") {
    throw new Error(
      `expected a terminal error, got ${terminal ? terminal.type : "no events"}`,
    );
  }
  return terminal.error;
}
