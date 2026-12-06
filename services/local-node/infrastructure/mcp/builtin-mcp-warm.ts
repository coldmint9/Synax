
import type { ChildProcess } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withoutExecutionContext } from "../runtime/execution-context.js";
import { logger } from "../runtime/logger.js";
import {
  SERENA_MCP_ID,
  SERENA_MCP_PACKAGE,
  resolveUvLaunch,
  type BuiltinMcpOptions,
} from "../runtime/config/builtin-mcp-servers.js";
import { mcpChildEnvironment } from "./mcp-launch-config.js";

export const SERENA_REQUEST_TIMEOUT_MS = 250_000;
const START_TIMEOUT_MS = 4 * 60_000;
const PROBE_TIMEOUT_MS = 3_000;
const PROBE_INTERVAL_MS = 500;
const STDERR_TAIL_BYTES = 4 * 1024;

export interface BuiltinWarmEndpoint {
  serverId: string;
  
  url: string;
  port: number;
  pid?: number;
  startedAt: number;
}

export type BuiltinWarmStatus = "idle" | "starting" | "ready" | "failed";

export interface BuiltinWarmState {
  status: BuiltinWarmStatus;
  endpoint?: BuiltinWarmEndpoint;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
}


export interface BuiltinWarmDeps {
  probe?: (url: string, signal: AbortSignal) => Promise<boolean>;
  allocatePort?: () => Promise<number>;
}

interface WarmProcess {
  child: ChildProcess;
  closed: Promise<void>;
  stop(): Promise<void>;
}

type LaunchWarmProcess = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; inheritEnv: false },
) => WarmProcess;

export interface BuiltinWarmOptions extends BuiltinMcpOptions {
  deps?: BuiltinWarmDeps;
  launch: LaunchWarmProcess;
}

interface WarmAttempt {
  lifetime: AbortController;
  process?: WarmProcess;
  failure?: BuiltinWarmState;
}

let state: BuiltinWarmState = { status: "idle" };
let active: WarmAttempt | undefined;
let startup: Promise<BuiltinWarmState> | undefined;
let retiring: Promise<void> | undefined;
let shuttingDown = false;

export function builtinWarmState(): BuiltinWarmState {
  return state;
}

function tail(previous: string, chunk: unknown): string {
  const next = `${previous}${String(chunk)}`;
  return next.length <= STDERR_TAIL_BYTES ? next : next.slice(-STDERR_TAIL_BYTES);
}

async function allocateLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate a loopback port")));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}






async function probeEndpoint(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "synax-warm-probe", version: "0" },
        },
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]),
    });
    void response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  }
}

function retireCurrent(): Promise<void> | undefined {
  const attempt = active;
  active = undefined;
  attempt?.lifetime.abort();
  const running = attempt?.process;
  if (running) {
    const pending = running.stop();
    retiring = pending;
    const clear = () => {
      if (retiring === pending) retiring = undefined;
    };
    void pending.then(clear, (error) => {
      logger.warn({ err: error }, "[mcp] serena warm process cleanup unconfirmed");
      
      void running.closed.then(clear, () => undefined);
    });
  }
  return retiring;
}


export async function stopBuiltinWarmup(): Promise<void> {
  shuttingDown = true;
  state = { status: "idle", finishedAt: Date.now() };
  await retireCurrent();
}


export function startBuiltinWarmup(options: BuiltinWarmOptions): Promise<BuiltinWarmState> {
  if (shuttingDown || state.status === "ready") return Promise.resolve(state);
  if (startup) return startup;
  const pending = launchSerena(options).finally(() => {
    if (startup === pending) startup = undefined;
  });
  startup = pending;
  return pending;
}


export async function recycleBuiltinWarmup(endpoint: BuiltinWarmEndpoint): Promise<void> {
  if (state.endpoint !== endpoint) return;
  state = { status: "idle" };
  await retireCurrent();
}

async function launchSerena(options: BuiltinWarmOptions): Promise<BuiltinWarmState> {
  const startedAt = Date.now();
  const previousStop = retireCurrent();
  const attempt: WarmAttempt = { lifetime: new AbortController() };
  const { signal } = attempt.lifetime;
  active = attempt;
  state = { status: "starting", startedAt };

  const cancelled = (): BuiltinWarmState => attempt.failure ?? { status: "idle" };
  const fail = (error: string): BuiltinWarmState => {
    if (active !== attempt) return cancelled();
    attempt.failure = state = { status: "failed", error, startedAt, finishedAt: Date.now() };
    retireCurrent();
    logger.warn({ err: error }, "[mcp] serena warm-up failed");
    return attempt.failure;
  };

  const deps = options.deps ?? {};
  try {
    await previousStop;
    signal.throwIfAborted();
    const uv = resolveUvLaunch(options);
    if (!uv) return fail("uv (uvx) is not installed");
    const port = await (deps.allocatePort ?? allocateLoopbackPort)();
    signal.throwIfAborted();
    const url = `http://127.0.0.1:${port}/mcp`;
    const args = [
      ...uv.prefixArgs,
      "--from",
      SERENA_MCP_PACKAGE,
      "serena",
      "start-mcp-server",
      
      "--context",
      "ide",
      "--agent-interface",
      "tools",
      "--transport",
      "streamable-http",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--enable-web-dashboard",
      "False",
      "--open-web-dashboard",
      "False",
      "--log-level",
      "WARNING",
      "--tool-timeout",
      
      
      String(SERENA_REQUEST_TIMEOUT_MS / 1000 + 30),
    ];
    
    const running = withoutExecutionContext(() =>
      options.launch(uv.command, args, {
        cwd: path.resolve(options.cwd ?? os.homedir()),
        env: { ...mcpChildEnvironment(options.env ?? process.env), NO_COLOR: "1" },
        inheritEnv: false,
      }),
    );
    attempt.process = running;
    const { child } = running;
    let stderr = "";
    child.stdout?.resume();
    child.stderr?.on("data", (chunk) => { stderr = tail(stderr, chunk); });
    child.on("error", (error) => { fail(error.message); });
    child.once("exit", (code, exitSignal) => {
      const detail = stderr.trim();
      fail(`serena warm server exited with ${code ?? exitSignal}${detail ? `: ${detail}` : ""}`);
    });

    const timeout = AbortSignal.timeout(START_TIMEOUT_MS);
    const probeSignal = AbortSignal.any([signal, timeout]);
    const probe = deps.probe ?? probeEndpoint;
    try {
      while (!(await probe(url, probeSignal))) {
        await delay(PROBE_INTERVAL_MS, undefined, { signal: probeSignal, ref: false });
      }
      probeSignal.throwIfAborted();
    } catch (error) {
      if (timeout.aborted && !signal.aborted) {
        return fail(`serena did not answer on ${url} within ${START_TIMEOUT_MS / 1000}s`);
      }
      throw error;
    }

    const endpoint: BuiltinWarmEndpoint = {
      serverId: SERENA_MCP_ID,
      url,
      port,
      ...(child.pid ? { pid: child.pid } : {}),
      startedAt,
    };
    state = { status: "ready", endpoint, startedAt, finishedAt: Date.now() };
    logger.info({ url, package: SERENA_MCP_PACKAGE }, "[mcp] serena warm endpoint ready");
    return state;
  } catch (error) {
    if (signal.aborted) return cancelled();
    return fail(error instanceof Error ? error.message : String(error));
  }
}


export async function resetBuiltinWarmupForTest(): Promise<void> {
  await retireCurrent();
  startup = undefined;
  shuttingDown = false;
  state = { status: "idle" };
}
