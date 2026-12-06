














import fs from "node:fs/promises";
import path from "node:path";

import { DATA_ROOT } from "../../../local-node/infrastructure/runtime/env.js";

export interface BackgroundTaskStart {
  sessionId: string;
  runId?: string;
  watch?: boolean;
  command: string;
  cwd?: string;
  stdin?: string;
}

export interface BackgroundTaskHandle {
  terminalId: string;
  pid: number | null;
  watching?: boolean;
}

export interface BackgroundTaskBackend {
  start(init: BackgroundTaskStart): Promise<BackgroundTaskHandle>;
  stop(init: { handle: BackgroundTaskHandle; sessionId: string }): Promise<void>;
}

export interface BackgroundHostOptions {
  
  origin: string;
  
  token?: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const START_PATH = "/gateway/background/start";
const STOP_PATH = "/gateway/background/stop";

function originOf(value: string): string {
  const trimmed = value.replace(/\/+$/, "");
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(trimmed))
    throw new Error("The interactive terminal host is not available.");
  return trimmed;
}

async function readAccessToken(): Promise<string> {
  return (await fs.readFile(path.join(DATA_ROOT, "runtime-access-token"), "utf8")).trim();
}






export function gatewayBackgroundBackend(
  options: BackgroundHostOptions,
): BackgroundTaskBackend {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const origin = originOf(options.origin);
  let cached: string | undefined;

  const authorization = async (): Promise<string> => {
    if (!cached) {
      cached = options.token || (await readAccessToken().catch(() => ""));
      if (!cached) throw new Error("The terminal host token is not available.");
    }
    return `Bearer ${cached}`;
  };

  const send = async (
    url: string,
    body: unknown,
  ): Promise<Record<string, unknown>> => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: await authorization(),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    const record = (parsed ?? {}) as Record<string, unknown>;
    if (!response.ok) {
      const message =
        typeof record.error === "string"
          ? record.error
          : `The terminal host refused the background command (HTTP ${response.status}).`;
      throw new Error(message);
    }
    return record;
  };

  return {
    async start(init) {
      const body = await send(`${origin}${START_PATH}`, {
        sessionId: init.sessionId,
        ...(init.runId ? { runId: init.runId } : {}),
        ...(init.watch === undefined ? {} : { watch: init.watch }),
        command: init.command,
        ...(init.cwd ? { cwd: init.cwd } : {}),
        ...(init.stdin === undefined ? {} : { stdin: init.stdin }),
      });
      const terminalId = typeof body.terminalId === "string" ? body.terminalId : null;
      if (!terminalId)
        throw new Error("The terminal host did not return a terminal id.");
      return {
        terminalId,
        pid: typeof body.pid === "number" ? body.pid : null,
        ...(typeof body.watching === "boolean" ? { watching: body.watching } : {}),
      };
    },

    async stop({ handle, sessionId }) {
      await send(`${origin}${STOP_PATH}`, {
        sessionId,
        terminalId: handle.terminalId,
      });
    },
  };
}
