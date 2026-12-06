











import http from "node:http";

import { activeToolHost, type ToolHostHandle } from "./tool-host-handle.js";


interface CommandManageAnswer {
  commandTaskId?: unknown;
  state?: unknown;
  error?: unknown;
  exitCode?: unknown;
}

export interface ToolHostCommandTaskInput {
  sessionId: string;
  
  runId: string;
  commandTaskId: string;
}

export interface ToolHostCancelResult {
  
  cancelled: boolean;
  
  error?: string;
}


export interface ToolHostTaskState {
  
  known: boolean;
  exitCode?: number | null;
  error?: string;
}


interface ExecuteStreamEvent {
  type?: string;
  result?: { result?: CommandManageAnswer; isError?: boolean };
  error?: { message?: string; code?: string };
}

const TIMEOUT_MS = 10_000;

function requestOptions(
  handle: ToolHostHandle,
  body: string,
): http.RequestOptions {
  return {
    socketPath: handle.socketPath,
    path: "/v1/execute",
    method: "POST",
    headers: {
      authorization: `Bearer ${handle.token}`,
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    },
    timeout: TIMEOUT_MS,
  };
}

interface CommandManageCall {
  answer?: CommandManageAnswer;
  
  failure?: string;
}







function callCommandManage(
  input: ToolHostCommandTaskInput,
  action: "status" | "cancel",
  reason: string,
): Promise<CommandManageCall> {
  const handle = activeToolHost();
  if (!handle) return Promise.resolve({ failure: "TOOL_HOST_UNAVAILABLE" });
  const requestId = `gateway:${action}:${input.commandTaskId}:${Date.now()}`;
  const body = JSON.stringify({
    requestId,
    sessionId: input.sessionId,
    runId: input.runId,
    callId: requestId,
    tool: "command.manage",
    input: { commandTaskId: input.commandTaskId, action, reason },
    context: {},
  });
  return new Promise<CommandManageCall>((resolve) => {
    let settled = false;
    const finish = (result: CommandManageCall) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const request = http.request(requestOptions(handle, body), (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
      });
      response.on("end", () => {
        
        if (response.statusCode && response.statusCode >= 400) {
          try {
            const body = JSON.parse(text) as {
              error?: { code?: string; message?: string };
            };
            return finish({
              failure:
                body.error?.message ?? body.error?.code ?? `HTTP ${response.statusCode}`,
            });
          } catch {
            return finish({ failure: `HTTP ${response.statusCode}` });
          }
        }
        let answer: CommandManageAnswer | undefined;
        let failure: string | undefined;
        for (const line of text.split("\n")) {
          if (!line.trim()) continue;
          let event: ExecuteStreamEvent;
          try {
            event = JSON.parse(line) as ExecuteStreamEvent;
          } catch {
            continue;
          }
          if (event.type === "error") failure = event.error?.message ?? event.error?.code;
          if (event.type === "result")
            answer = (event.result?.result ?? undefined) as CommandManageAnswer | undefined;
        }
        if (failure) return finish({ failure });
        if (!answer) return finish({ failure: "NO_TOOL_HOST_ANSWER" });
        return finish({ answer });
      });
    });
    request.on("timeout", () => {
      request.destroy();
      finish({ failure: "TOOL_HOST_TIMEOUT" });
    });
    request.on("error", (error) => {
      finish({ failure: error.message });
    });
    request.end(body);
  });
}







export async function cancelToolHostCommandTask(
  input: ToolHostCommandTaskInput,
): Promise<ToolHostCancelResult> {
  const call = await callCommandManage(
    input,
    "cancel",
    "Stopped from the background task panel.",
  );
  if (call.failure) return { cancelled: false, error: call.failure };
  const answer = call.answer;
  if (answer?.state !== "settled") return { cancelled: false, error: "TOOL_HOST_DID_NOT_CANCEL" };
  const error = typeof answer.error === "string" && answer.error ? answer.error : undefined;
  return { cancelled: true, ...(error ? { error } : {}) };
}








export async function toolHostCommandTaskState(
  input: ToolHostCommandTaskInput,
): Promise<ToolHostTaskState> {
  const call = await callCommandManage(input, "status", "Reconcile the background task row.");
  if (call.failure) {
    
    
    
    
    const lost = /does not belong|SESSION_NOT_FOUND|not ensured/i.test(call.failure);
    return lost ? { known: false } : { known: true };
  }
  const answer = call.answer;
  if (!answer) return { known: true };
  return {
    known: true,
    exitCode: typeof answer.exitCode === "number" ? answer.exitCode : null,
    ...(typeof answer.error === "string" && answer.error ? { error: answer.error } : {}),
  };
}
