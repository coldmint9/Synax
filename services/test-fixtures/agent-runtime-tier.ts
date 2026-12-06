import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";








const fixtureDirectory = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(fixtureDirectory, "../..");
export const agentRuntimeDirectory = path.join(
  projectRoot,
  "services/local-node/modules/agent-runtime",
);

const TEST_FILE = /\.(test|spec)\.tsx?$/;

const RUNTIME_FIXTURE_IMPORT =
  /from\s+["'][^"']*(?:test-fixtures\/rust-runtime|agent-runtime-fixtures)[^"']*["']/;

const RUNTIME_NAME = /\.(integration|runtime)\.(test|spec)\.tsx?$/;

function listTestFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...listTestFiles(absolute));
    else if (TEST_FILE.test(entry.name)) found.push(absolute);
  }
  return found;
}


function relative(absolute: string): string {
  return path.relative(projectRoot, absolute).split(path.sep).join("/");
}

export interface AgentRuntimeTiers {
  runtime: string[];
  unit: string[];
}

export function classifyAgentRuntimeTests(): AgentRuntimeTiers {
  const runtime: string[] = [];
  const unit: string[] = [];
  for (const absolute of listTestFiles(agentRuntimeDirectory).sort()) {
    const source = readFileSync(absolute, "utf8");
    const needsRuntime = RUNTIME_NAME.test(absolute) || RUNTIME_FIXTURE_IMPORT.test(source);
    (needsRuntime ? runtime : unit).push(relative(absolute));
  }
  return { runtime, unit };
}
