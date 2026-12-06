import "dotenv/config";
import { resolveDataRoot } from "./data-root.js";


export function env(key: string, fallback?: string): string {
  return process.env[key] ?? fallback ?? "";
}


export const PORT = Number(env("PORT", "3210"));


export const NODE_ENV = env("NODE_ENV", "development");


export const LOG_LEVEL = env("LOG_LEVEL", "info");


export const DATA_ROOT = env("DATA_ROOT", resolveDataRoot());


export const isDev = NODE_ENV === "development";


export const CONTEXT_SESSION_TTL_HOURS = Number(
  env("CONTEXT_SESSION_TTL_HOURS", "72"),
);


export const CONTEXT_TOKEN_WARNING_THRESHOLD = Number(
  env("CONTEXT_TOKEN_WARNING_THRESHOLD", "32000"),
);


export const CONTEXT_MEMORY_MAX_PER_PROJECT = Number(
  env("CONTEXT_MEMORY_MAX_PER_PROJECT", "500"),
);


export const CONTEXT_TOOL_CLEAR_THRESHOLD = Number(
  env("CONTEXT_TOOL_CLEAR_THRESHOLD", "0.8"),
);


export const CONTEXT_TOOL_CLEAR_KEEP_RECENT = Number(
  env("CONTEXT_TOOL_CLEAR_KEEP_RECENT", "3"),
);


export const CONTEXT_TOOL_CLEAR_EXCLUDE = env(
  "CONTEXT_TOOL_CLEAR_EXCLUDE",
  "task.create,task.update,task.get,task.list",
).split(",");





export const PERMISSION_TIMEOUT_MS = Number(
  env("PERMISSION_TIMEOUT_MS", "600000"),
);


export const AGENT_SESSION_CHILD_READY_TIMEOUT_MS = Number(
  env("AGENT_SESSION_CHILD_READY_TIMEOUT_MS", "30000"),
);


export type SynaxDeployment = "local" | "cloud";


export function synaxDeployment(): SynaxDeployment {
  return env("SYNAX_DEPLOYMENT", "local").trim().toLowerCase() === "cloud"
    ? "cloud"
    : "local";
}






export function llmRateLimiterEnabled(): boolean {
  const raw = env("AGENT_LLM_RATE_LIMITER", "");
  if (raw === "") return false;
  return !["0", "false", "off"].includes(raw.trim().toLowerCase());
}



export const EMBEDDING_BASE_URL = env(
  "EMBEDDING_BASE_URL",
  "http://127.0.0.1:8080",
);
