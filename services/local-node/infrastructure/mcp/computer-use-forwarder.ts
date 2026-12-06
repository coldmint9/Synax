















import { onParentMessage, parentChannelAvailable, postParentMessage } from "../runtime/parent-channel.js";


export interface ForwardedComputerUseTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  [key: string]: unknown;
}

export interface ForwardedComputerUseCallResult {
  text: string;
  isError: boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}





export const COMPUTER_USE_CALL_TIMEOUT_MS = 120_000;

const pending = new Map<string, PendingRequest>();
let listening = false;
let sequence = 0;







export function computerUseForwardingEnabled(): boolean {
  return process.env.SYNAX_COMPUTER_USE_FORWARD === "1" && parentChannelAvailable();
}

function settle(message: {
  requestId: string;
  ok: boolean;
  tools?: unknown[];
  result?: { text: string; isError: boolean };
  outcomeUnknown?: boolean;
  error?: string;
}): void {
  const entry = pending.get(message.requestId);
  if (!entry) return;
  pending.delete(message.requestId);
  clearTimeout(entry.timer);
  if (!message.ok) {
    const reason = message.outcomeUnknown
      ? `${message.error ?? "Computer Use call failed"} The operation outcome is unknown; reobserve before acting again and do not repeat it.`
      : (message.error ?? "Computer Use call failed");
    entry.reject(new Error(reason));
    return;
  }
  entry.resolve(message);
}

function ensureListening(): void {
  if (listening) return;
  listening = true;
  onParentMessage((message) => {
    if (!message || typeof message !== "object") return;
    if ((message as { type?: unknown }).type !== "mcp:computer-use-response") return;
    settle(message as Parameters<typeof settle>[0]);
  });
}

function request(message: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  ensureListening();
  const requestId = `cua-${process.pid}-${(sequence += 1)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      
      reject(
        new Error(
          `Computer Use request timed out after ${timeoutMs}ms. The operation outcome is unknown; reobserve before acting again and do not repeat it.`,
        ),
      );
    }, timeoutMs);
    pending.set(requestId, { resolve, reject, timer });
    if (!postParentMessage({ ...message, requestId, timeoutMs })) {
      pending.delete(requestId);
      clearTimeout(timer);
      reject(new Error("Computer Use forwarding is unavailable: the parent channel is closed."));
    }
  });
}


export async function forwardComputerUseListTools(
  sessionId: string,
  timeoutMs: number,
): Promise<ForwardedComputerUseTool[]> {
  const response = (await request(
    { type: "mcp:computer-use-request", operation: "list-tools", sessionId },
    timeoutMs,
  )) as { tools?: unknown[] };
  return (response.tools ?? []) as ForwardedComputerUseTool[];
}


export async function forwardComputerUseCall(
  sessionId: string,
  toolName: string,
  args: unknown,
  timeoutMs: number,
): Promise<ForwardedComputerUseCallResult> {
  const response = (await request(
    { type: "mcp:computer-use-request", operation: "call", sessionId, toolName, args },
    timeoutMs,
  )) as { result?: ForwardedComputerUseCallResult };
  return response.result ?? { text: "", isError: false };
}


export function resetComputerUseForwarding(): void {
  for (const [, entry] of pending) clearTimeout(entry.timer);
  pending.clear();
  listening = false;
  sequence = 0;
}
