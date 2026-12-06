import fs from "node:fs";
import path from "node:path";
import { DATA_ROOT } from "../../../infrastructure/runtime/env.js";
import { runtimeAsset } from "../../../infrastructure/runtime/runtime-paths.js";
import { logger } from "../../../infrastructure/runtime/logger.js";
import { sandboxConfigForSession } from "../sandbox/index.js";
import { agentRuntimeStore } from "../session-store.js";
import { sessionHomeName } from "../tools/session-home.js";
import { workspaceRoot } from "../tools/workspace.js";
import { SANDBOX_DIRECTORY } from "./limits.js";
import {
  processArtifactPolicy,
  sessionProcessScratchDir,
} from "../process-scratch.js";


const STALE_RUN_MS = 24 * 60 * 60_000;
const MAX_SWEPT_RUNS = 20;








export interface PreparedPythonSandbox {
  
  root: string;
  
  runDirectory: string;
  guardPath: string;
  
  scriptPath: string;
  config: {
    private: string;
    script: string;
    sandbox: string;
    readRoots: string[];
    writeRoots: string[];
    blockedExtensions: string[];
    maxDepth: number;
    restricted: boolean;
    workspaceRoots: string[];
    processScratch: string;
    processArtifacts: {
      directoryNames: string[];
      directoryPattern: string;
      rootScreenshotExtensions: string[];
      rootAssetBasenames: string[];
    };
  };
  cwd: string;
  env: NodeJS.ProcessEnv;
  dispose(): void;
}

function realpathOrSelf(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function uniqueRoots(roots: string[]): string[] {
  const seen = new Set<string>();
  for (const root of roots.map(realpathOrSelf)) seen.add(root);
  return [...seen];
}

function sweepStaleRuns(root: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return;
  }
  const cutoff = Date.now() - STALE_RUN_MS;
  let removed = 0;
  for (const name of names) {
    if (removed >= MAX_SWEPT_RUNS || !name.startsWith("run-")) continue;
    const candidate = path.join(root, name);
    try {
      if (fs.lstatSync(candidate).mtimeMs >= cutoff) continue;
      fs.rmSync(candidate, { recursive: true, force: true, maxRetries: 2, retryDelay: 25 });
      removed += 1;
    } catch {
    }
  }
}





function delegatedWriteRoots(sessionId: string, workspace: string): string[] | null {
  const metadata = agentRuntimeStore.tryGetSession(sessionId)?.sessionMetadata;
  const subagent = metadata?.subagentProfile as { profile?: { writeScope?: string[] } } | undefined;
  const specialist = metadata?.specialist as { writeScope?: string[] } | undefined;
  const scope = [subagent?.profile?.writeScope, specialist?.writeScope]
    .find((values): values is string[] => Array.isArray(values) && values.length > 0);
  if (!scope) return null;
  return scope.map((entry) => realpathOrSelf(path.resolve(workspace, entry)));
}

export function preparePythonSandbox(input: {
  sessionId: string;
  cwd: string;
}): PreparedPythonSandbox {
  const root = path.join(DATA_ROOT, SANDBOX_DIRECTORY, sessionHomeName(input.sessionId));
  const scratch = path.join(root, "tmp");
  
  const config = sandboxConfigForSession(input.sessionId);
  const workspace = workspaceRoot(input.sessionId);
  const processScratch = sessionProcessScratchDir(DATA_ROOT, input.sessionId);
  const guardPath = runtimeAsset(import.meta.url, "guard.py", "python-execution/guard.py");
  const projectRoots = uniqueRoots([workspace, ...(config.workspaceRoots ?? [])]);
  
  const boundary = uniqueRoots([...projectRoots, root, processScratch]);
  const unrestricted = config.unrestricted;
  const delegated = unrestricted ? null : delegatedWriteRoots(input.sessionId, workspace);
  fs.mkdirSync(processScratch, { recursive: true, mode: 0o700 });
  fs.mkdirSync(scratch, { recursive: true, mode: 0o700 });
  sweepStaleRuns(root);
  const runDirectory = fs.mkdtempSync(path.join(root, "run-"));
  fs.chmodSync(runDirectory, 0o700);

  const dispose = (): void => {
    try {
      fs.rmSync(runDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (error) {
      
      logger.warn(
        { event: "python.run.cleanup", runDirectory, message: error instanceof Error ? error.message : String(error) },
        "python.run could not remove its run directory",
      );
    }
  };

  
  const scriptPath = path.join(fs.realpathSync(runDirectory), "main.py");

  const env: NodeJS.ProcessEnv = {
    HOME: root,
    USERPROFILE: root,
    TMPDIR: scratch,
    TMP: scratch,
    TEMP: scratch,
    XDG_CACHE_HOME: path.join(root, ".cache"),
    XDG_CONFIG_HOME: path.join(root, ".config"),
    XDG_DATA_HOME: path.join(root, ".local", "share"),
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
    SYNAX_SANDBOX: root,
    SYNAX_WORKSPACE: input.cwd,
    SYNAX_PROCESS_SCRATCH: processScratch,
  };
  for (const key of ["SystemRoot", "WINDIR", "SYSTEMROOT"]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }

  return {
    root,
    runDirectory,
    guardPath,
    scriptPath,
    config: {
      private: runDirectory,
      script: scriptPath,
      sandbox: root,
      readRoots: boundary,
      writeRoots: delegated ? uniqueRoots([...delegated, root, processScratch]) : boundary,
      blockedExtensions: unrestricted ? [] : [...config.blockedExtensions],
      maxDepth: Number.isFinite(config.maxDepth) ? config.maxDepth : 4096,
      restricted: !unrestricted,
      workspaceRoots: projectRoots,
      processScratch,
      processArtifacts: processArtifactPolicy(),
    },
    cwd: input.cwd,
    env,
    dispose,
  };
}
