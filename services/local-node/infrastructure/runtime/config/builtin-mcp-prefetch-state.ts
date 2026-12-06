import fs from "node:fs";
import path from "node:path";
import { DATA_ROOT } from "../env.js";








export type BuiltinPrefetchStatus = "pending" | "ready" | "failed";

export interface BuiltinPrefetchState {
  status: BuiltinPrefetchStatus;
  
  package?: string;
  
  pid?: number;
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

const states = new Map<string, BuiltinPrefetchState>();

function stateDirectory(): string {
  const configured = process.env.SYNAX_MCP_PREFETCH_STATE_DIR?.trim();
  return configured && path.isAbsolute(configured)
    ? configured
    : path.join(DATA_ROOT, "mcp-prefetch");
}

function stateFile(id: string): string {
  return path.join(stateDirectory(), `${id}.json`);
}

function readState(id: string): BuiltinPrefetchState | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(stateFile(id), "utf8")) as Partial<BuiltinPrefetchState>;
    if (
      value.status !== "pending" &&
      value.status !== "ready" &&
      value.status !== "failed"
    )
      return undefined;
    if (typeof value.startedAt !== "number") return undefined;
    const state: BuiltinPrefetchState = {
      status: value.status,
      startedAt: value.startedAt,
      ...(typeof value.package === "string" ? { package: value.package } : {}),
      ...(typeof value.pid === "number" ? { pid: value.pid } : {}),
      ...(typeof value.error === "string" ? { error: value.error } : {}),
      ...(typeof value.finishedAt === "number" ? { finishedAt: value.finishedAt } : {}),
    };
    
    
    
    if (state.status === "pending" && Date.now() - state.startedAt > 20 * 60_000)
      return {
        ...state,
        status: "failed",
        error: "The previous background install did not finish; restart the app to retry.",
        finishedAt: Date.now(),
      };
    return state;
  } catch {
    return undefined;
  }
}

export function builtinPrefetchState(
  id: string,
): BuiltinPrefetchState | undefined {
  return states.get(id) ?? readState(id);
}

export function setBuiltinPrefetchState(
  id: string,
  state: BuiltinPrefetchState,
): void {
  states.set(id, state);
  try {
    fs.mkdirSync(stateDirectory(), { recursive: true });
    fs.writeFileSync(stateFile(id), JSON.stringify(state), "utf8");
  } catch {
    
  }
}


export function resetBuiltinPrefetchStates(): void {
  states.clear();
  try {
    fs.rmSync(stateDirectory(), { recursive: true, force: true });
  } catch {
  }
}
