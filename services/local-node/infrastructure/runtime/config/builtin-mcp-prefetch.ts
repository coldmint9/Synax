import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { logger } from "../logger.js";
import { mcpChildEnvironment } from "../../mcp/mcp-launch-config.js";
import {
  SERENA_MCP_ID,
  SERENA_MCP_PACKAGE,
  resolveUvLaunch,
  type BuiltinMcpOptions,
} from "./builtin-mcp-servers.js";
import { setBuiltinPrefetchState, builtinPrefetchState } from "./builtin-mcp-prefetch-state.js";

const PREFETCH_TIMEOUT_MS = 15 * 60_000;
const STDERR_TAIL_BYTES = 4 * 1024;

let started = false;

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function tail(previous: string, chunk: unknown): string {
  const next = `${previous}${String(chunk)}`;
  return next.length <= STDERR_TAIL_BYTES ? next : next.slice(-STDERR_TAIL_BYTES);
}









export function startBuiltinMcpPrefetch(
  options: BuiltinMcpOptions = {},
): boolean {
  if (started) return false;
  if (process.env.SYNAX_MCP_PREFETCH === "0") return false;
  if (process.env.NODE_ENV === "test") return false;
  const existing = builtinPrefetchState(SERENA_MCP_ID);
  if (existing?.status === "ready" && existing.package === SERENA_MCP_PACKAGE)
    return false;
  if (
    existing?.status === "pending" &&
    existing.pid !== undefined &&
    existing.pid !== process.pid &&
    processAlive(existing.pid)
  )
    return false;
  const uv = resolveUvLaunch(options);
  if (!uv) {
    setBuiltinPrefetchState(SERENA_MCP_ID, {
      status: "failed",
      package: SERENA_MCP_PACKAGE,
      error: "uv (uvx) is not installed",
      startedAt: Date.now(),
      finishedAt: Date.now(),
    });
    return false;
  }
  started = true;
  setBuiltinPrefetchState(SERENA_MCP_ID, {
    status: "pending",
    package: SERENA_MCP_PACKAGE,
    pid: process.pid,
    startedAt: Date.now(),
  });
  const args = [
    ...uv.prefixArgs,
    "--from",
    SERENA_MCP_PACKAGE,
    "serena",
    "--version",
  ];
  let stderr = "";
  let settled = false;
  let child: ChildProcess | undefined;
  const finish = (status: "ready" | "failed", error?: string) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    setBuiltinPrefetchState(SERENA_MCP_ID, {
      status,
      package: SERENA_MCP_PACKAGE,
      pid: process.pid,
      ...(error ? { error } : {}),
      startedAt: startedAt,
      finishedAt: Date.now(),
    });
    if (status === "ready")
      logger.info({ package: SERENA_MCP_PACKAGE }, "[mcp] serena package prefetched");
    else
      logger.warn(
        { package: SERENA_MCP_PACKAGE, err: error },
        "[mcp] serena package prefetch failed",
      );
  };
  const startedAt = Date.now();
  const timer = setTimeout(() => {
    try { child?.kill("SIGTERM"); } catch { }
    finish("failed", `install did not finish within ${PREFETCH_TIMEOUT_MS / 60_000} minutes`);
  }, PREFETCH_TIMEOUT_MS);
  timer.unref?.();
  try {
    child = spawn(uv.command, args, {
      cwd: path.resolve(options.cwd ?? process.cwd()),
      env: {
        ...mcpChildEnvironment(options.env ?? process.env),
        UV_HTTP_TIMEOUT: "120",
        NO_COLOR: "1",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr?.on("data", (chunk) => { stderr = tail(stderr, chunk); });
    child.on("error", (error) => finish("failed", error.message));
    child.on("exit", (code) => {
      if (code === 0) finish("ready");
      else finish("failed", `installer exited with ${code ?? "signal"}${stderr.trim() ? `: ${stderr.trim()}` : ""}`);
    });
    child.unref();
    process.once("exit", () => {
      try { child?.kill("SIGTERM"); } catch { }
    });
    return true;
  } catch (error) {
    finish("failed", error instanceof Error ? error.message : String(error));
    return false;
  }
}
