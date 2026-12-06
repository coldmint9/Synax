













import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { logger } from "../local-node/infrastructure/runtime/logger.js";
import { TOOL_HOST_SOCKET_ENV, TOOL_HOST_TOKEN_ENV } from "./protocol.js";
import {
  TOOL_HOST_ASSETS_DIR_ENV,
  TOOL_HOST_MCP_SERVERS_ENV,
  TOOL_HOST_PARENT_WATCH_ENV,
  TOOL_HOST_READY_PREFIX,
} from "./entrypoint.js";

export type ToolHostStatus =
  | "starting"
  | "ready"
  | "backoff"
  | "failed"
  | "stopped";

export interface ToolHostHandle {
  readonly socketPath: string;
  readonly token: string;
  process?: ChildProcess;
  status: ToolHostStatus;
  waitUntilReady(): Promise<void>;
  stop(): Promise<void>;
}

export interface ToolHostSupervisorOptions {
  
  entry?: string;
  socketPath?: string;
  token?: string;
  
  env?: NodeJS.ProcessEnv;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  restartDelaysMs?: number[];
  
  probe?: (socketPath: string, token: string) => Promise<void>;
}

const READY_PREFIX = TOOL_HOST_READY_PREFIX;
const PROBE_INTERVAL_MS = 50;








export function resolveToolHostEntry(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const candidates = [
    env.SYNAX_TOOL_HOST_ENTRY,
    process.argv[1]
      ? path.resolve(path.dirname(process.argv[1]), "workers", "tool-host.cjs")
      : undefined,
    path.resolve(process.cwd(), "server-dist", "workers", "tool-host.cjs"),
    path.resolve(process.cwd(), "services", "tool-host", "main.ts"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  return candidates.find((candidate) => existsSync(candidate));
}


export function toolHostEnvironment(handle: {
  socketPath: string;
  token: string;
}): NodeJS.ProcessEnv {
  return {
    [TOOL_HOST_SOCKET_ENV]: handle.socketPath,
    [TOOL_HOST_TOKEN_ENV]: handle.token,
  };
}

function defaultSocketPath(): string {
  const key = createHash("sha256")
    .update(path.resolve(process.cwd()))
    .digest("hex")
    .slice(0, 12);
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\synax-tool-host-${key}-${process.pid}`;
  }
  return path.join(os.tmpdir(), `synax-tool-host-${key}-${process.pid}.sock`);
}


export function probeToolHostHealth(
  socketPath: string,
  token: string,
  timeoutMs = 1_000,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = http.request(
      {
        socketPath,
        path: "/v1/health",
        
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-length": "0",
        },
        timeout: timeoutMs,
      },
      (response) => {
        response.resume();
        response.on("end", () => {
          if (response.statusCode === 200) resolve();
          else
            reject(
              new Error(`tool host health returned HTTP ${response.statusCode}`),
            );
        });
        response.on("error", reject);
      },
    );
    request.on("timeout", () => {
      request.destroy(new Error("tool host health probe timed out"));
    });
    request.on("error", reject);
    request.end();
  });
}


export class ToolHostSupervisor implements ToolHostHandle {
  readonly socketPath: string;
  readonly token: string;
  process?: ChildProcess;
  status: ToolHostStatus = "starting";

  private readonly entry: string;
  private readonly extraEnv: NodeJS.ProcessEnv;
  private readonly startTimeout: number;
  private readonly stopTimeout: number;
  private readonly delays: number[];
  private readonly probe: (socketPath: string, token: string) => Promise<void>;
  private readonly logDrains = new WeakMap<ChildProcess, Promise<void>>();
  private readonly waiters = new Set<{
    resolve: () => void;
    reject: (error: Error) => void;
  }>();
  private wanted = true;
  private attempt = 0;
  private failures = 0;
  private readyAt = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private pending?: Promise<void>;
  private stopping?: Promise<void>;
  private failure?: Error;

  constructor(options: ToolHostSupervisorOptions = {}) {
    const entry = options.entry ?? resolveToolHostEntry();
    if (!entry) {
      throw new Error(
        "Tool host entry not found. Build it with `npm run build`, or set SYNAX_TOOL_HOST_ENTRY.",
      );
    }
    if (options.entry !== undefined && !existsSync(entry)) {
      throw new Error(`Tool host entry not found: ${entry}`);
    }
    this.entry = entry;
    this.socketPath = options.socketPath ?? defaultSocketPath();
    this.token = options.token ?? randomBytes(32).toString("hex");
    this.extraEnv = { ...options.env };
    this.startTimeout = options.startTimeoutMs ?? 20_000;
    this.stopTimeout = options.stopTimeoutMs ?? 5_000;
    this.delays = options.restartDelaysMs ?? [100, 500, 1500];
    this.probe = options.probe ?? probeToolHostHealth;
  }

  async start(): Promise<void> {
    if (!this.wanted) {
      throw this.failure ?? new Error("Tool host supervisor stopped.");
    }
    if (this.pending) {
      return this.status === "ready" ? Promise.resolve() : this.waitUntilReady();
    }
    this.pending = this.launch().catch((error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.fail(failure);
      throw failure;
    });
    return this.pending;
  }

  waitUntilReady(): Promise<void> {
    if (this.status === "ready") return Promise.resolve();
    if (this.status === "failed" || this.status === "stopped") {
      return Promise.reject(
        this.failure ?? new Error("Tool host supervisor stopped."),
      );
    }
    return new Promise((resolve, reject) =>
      this.waiters.add({ resolve, reject }),
    );
  }

  private command(): { command: string; args: string[] } {
    if (/\.(?:ts|mts|cts)$/.test(this.entry)) {
      return { command: process.execPath, args: ["--import", "tsx", this.entry] };
    }
    return { command: process.execPath, args: [this.entry] };
  }

  private async launch(): Promise<void> {
    const attempt = ++this.attempt;
    this.status = "starting";
    const { command, args } = this.command();
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ...this.extraEnv,
        
        
        
        ELECTRON_RUN_AS_NODE: "1",
        [TOOL_HOST_SOCKET_ENV]: this.socketPath,
        [TOOL_HOST_TOKEN_ENV]: this.token,
        [TOOL_HOST_PARENT_WATCH_ENV]: "1",
      },
      
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.process = child;
    child.stdin?.on("error", () => undefined);
    child.on("error", (error) => {
      logger.error({ error, toolHostPid: child.pid }, "[tool-host] process error");
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8192);
      process.stderr.write(chunk);
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      if (text.includes(READY_PREFIX)) return;
      process.stderr.write(chunk);
    });
    this.logDrains.set(
      child,
      new Promise((resolve) =>
        child.once("close", () => {
          resolve();
        }),
      ),
    );
    child.once("exit", (code, signal) => {
      if (
        this.wanted &&
        attempt === this.attempt &&
        this.status === "ready"
      ) {
        if (Date.now() - this.readyAt >= 60_000) this.failures = 0;
        this.schedule(
          new Error(`Tool host exited (${code ?? signal ?? "unknown"}).`),
        );
      }
    });

    const deadline = Date.now() + this.startTimeout;
    for (;;) {
      if (!this.wanted || attempt !== this.attempt) {
        await this.terminate(child);
        throw new Error("Tool host startup was cancelled.");
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `Tool host exited before it was ready (${child.exitCode ?? child.signalCode}): ${stderr}`,
        );
      }
      try {
        await this.probe(this.socketPath, this.token);
        break;
      } catch (error) {
        if (Date.now() >= deadline) {
          throw new Error(
            `Tool host did not become ready within ${this.startTimeout}ms: ${
              error instanceof Error ? error.message : String(error)
            }${stderr ? `\n${stderr}` : ""}`,
          );
        }
        await delay(PROBE_INTERVAL_MS);
      }
    }
    this.status = "ready";
    this.readyAt = Date.now();
    for (const waiter of this.waiters) waiter.resolve();
    this.waiters.clear();
    logger.info(
      { toolHostPid: child.pid, socketPath: this.socketPath },
      "[tool-host] started",
    );
  }

  private schedule(error: Error): void {
    if (!this.wanted) return;
    if (this.failures >= this.delays.length) {
      this.fail(error);
      return;
    }
    this.status = "backoff";
    const delayMs = this.delays[this.failures++];
    logger.warn(
      { error: error.message, delay: delayMs, attempt: this.failures },
      "[tool-host] restarting",
    );
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.wanted) return;
      this.pending = this.launch().catch((restartError: unknown) =>
        this.schedule(
          restartError instanceof Error
            ? restartError
            : new Error(String(restartError)),
        ),
      );
    }, delayMs);
  }

  private fail(error: Error): void {
    if (this.status !== "stopped") {
      logger.error({ error: error.message }, "[tool-host] failed");
    }
    this.failure = error;
    this.wanted = false;
    if (this.status !== "stopped") this.status = "failed";
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    for (const waiter of this.waiters) waiter.reject(error);
    this.waiters.clear();
  }

  private terminate(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) {
      return this.logDrains.get(child) ?? Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const force = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }, this.stopTimeout);
      const done = (): void => {
        clearTimeout(force);
        child.off("exit", done);
        resolve();
      };
      child.once("exit", done);
      child.stdin?.end();
      child.kill("SIGTERM");
    }).then(() => this.logDrains.get(child));
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.wanted = false;
    this.status = "stopped";
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    for (const waiter of this.waiters) {
      waiter.reject(new Error("Tool host supervisor stopped."));
    }
    this.waiters.clear();
    this.stopping = (async () => {
      if (this.process) await this.terminate(this.process);
      await this.pending?.catch(() => undefined);
    })();
    return this.stopping;
  }
}

export interface StartToolHostOptions extends ToolHostSupervisorOptions {
  
  mcpServers?: unknown[];
  
  assetsDir?: string;
}









export async function startToolHost(
  options: StartToolHostOptions = {},
): Promise<ToolHostHandle | undefined> {
  if (process.env.SYNAX_TOOL_HOST === "0") {
    logger.info(
      { event: "tool_host.disabled" },
      "[tool-host] disabled by SYNAX_TOOL_HOST=0",
    );
    return undefined;
  }
  const supervisor = new ToolHostSupervisor({
    ...options,
    env: {
      ...options.env,
      ...(options.mcpServers && options.mcpServers.length > 0
        ? { [TOOL_HOST_MCP_SERVERS_ENV]: JSON.stringify(options.mcpServers) }
        : {}),
      ...(options.assetsDir
        ? { [TOOL_HOST_ASSETS_DIR_ENV]: options.assetsDir }
        : {}),
    },
  });
  try {
    await supervisor.start();
    return supervisor;
  } catch (error) {
    logger.error(
      {
        event: "tool_host.start_failed",
        error: error instanceof Error ? error.message : String(error),
      },
      "[tool-host] could not start; RPC tools stay unavailable",
    );
    await supervisor.stop().catch(() => undefined);
    return undefined;
  }
}
