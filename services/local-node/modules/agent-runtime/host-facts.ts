import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { logger } from "../../infrastructure/runtime/logger.js";














export interface HostToolFacts {
  
  version: string | null;
  
  path: string;
}

export interface HostFactsSnapshot {
  
  probedAt: number;
  
  tools: Record<string, HostToolFacts | null>;
  
  env: Record<string, string>;
}

export interface HostProbeResult {
  status: number | null;
  
  output: string;
  timedOut: boolean;
}

export type HostProbeRunner = (
  command: string,
  args: string[],
  options: { timeoutMs: number; env: NodeJS.ProcessEnv; shell: boolean },
) => Promise<HostProbeResult>;

export interface HostFactsProbeOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  
  run?: HostProbeRunner;
  now?: () => number;
}

interface ToolProbe {
  name: string;
  command: string;
  args: string[];
  timeoutMs?: number;
}

const PROBE_TIMEOUT_MS = 6_000;

const JVM_TOOL_PROBE_TIMEOUT_MS = 12_000;
const MAX_PARALLEL_PROBES = 5;
const MAX_PROBE_OUTPUT_CHARS = 8_000;
const SNAPSHOT_TTL_MS = 10 * 60_000;


const TOOL_PROBES: readonly ToolProbe[] = [
  { name: "java", command: "java", args: ["-version"] },
  { name: "mvn", command: "mvn", args: ["-version"], timeoutMs: JVM_TOOL_PROBE_TIMEOUT_MS },
  { name: "gradle", command: "gradle", args: ["--version"], timeoutMs: JVM_TOOL_PROBE_TIMEOUT_MS },
  { name: "node", command: "node", args: ["--version"] },
  { name: "npm", command: "npm", args: ["--version"] },
  { name: "pnpm", command: "pnpm", args: ["--version"] },
  { name: "yarn", command: "yarn", args: ["--version"] },
  { name: "python3", command: "python3", args: ["--version"] },
  { name: "python", command: "python", args: ["--version"] },
  { name: "uv", command: "uv", args: ["--version"] },
  { name: "git", command: "git", args: ["--version"] },
  { name: "go", command: "go", args: ["version"] },
  { name: "rustc", command: "rustc", args: ["--version"] },
  { name: "bash", command: "bash", args: ["--version"] },
  { name: "zsh", command: "zsh", args: ["--version"] },
];


const TOOLCHAIN_ENV_KEYS = [
  "JAVA_HOME",
  "MAVEN_HOME",
  "M2_HOME",
  "GRADLE_HOME",
  "GRADLE_USER_HOME",
  "NVM_DIR",
  "NVM_BIN",
  "PNPM_HOME",
  "PYENV_ROOT",
  "VIRTUAL_ENV",
  "CONDA_PREFIX",
  "GOROOT",
  "GOPATH",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "HOMEBREW_PREFIX",
] as const;

const VERSION_PATTERNS: Record<string, RegExp> = {
  java: /version "([^"]+)"/,
  mvn: /Apache Maven ([\w.+-]+)/,
  gradle: /Gradle ([\w.+-]+)/,
  node: /^v?(\d[\w.+-]*)$/m,
  npm: /^(\d[\w.+-]*)$/m,
  pnpm: /^(\d[\w.+-]*)$/m,
  yarn: /^v?(\d[\w.+-]*)$/m,
  python3: /Python ([\w.+-]+)/,
  python: /Python ([\w.+-]+)/,
  uv: /uv ([\w.+-]+)/,
  git: /git version ([\w.+-]+)/,
  go: /go version go([\w.+-]+)/,
  rustc: /rustc ([\w.+-]+)/,
  bash: /version ([\w.+-]+)/,
  zsh: /zsh ([\w.+-]+)/,
};


let snapshot: HostFactsSnapshot | null = null;
let inflight: Promise<HostFactsSnapshot | null> | null = null;


export function hostFactsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== "test";
}

export function readHostFacts(): HostFactsSnapshot | null {
  return snapshot;
}


export function primeHostFacts(next: HostFactsSnapshot | null): void {
  snapshot = next;
}

export function resetHostFacts(): void {
  snapshot = null;
  inflight = null;
}





export function resolveOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const pathValue = env.PATH ?? env.Path ?? "";
  const windows = platform === "win32";
  const directories = pathValue.split(windows ? ";" : ":");
  const extensions = windows
    ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  for (const rawDirectory of directories) {
    
    const directory = rawDirectory.trim().replace(/^"(.*)"$/, "$1");
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = path.join(directory, `${command}${extension.toLowerCase()}`);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        if (!windows) fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
      }
    }
  }
  return null;
}


export function parseToolVersion(
  name: string,
  output: string,
  status: number | null = 0,
): string | null {
  const pattern = VERSION_PATTERNS[name];
  const match = pattern?.exec(output);
  if (match?.[1]) return match[1].trim();
  
  if (status !== 0) return null;
  const line = output
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find(Boolean);
  if (!line) return null;
  return line.length > 60 ? line.slice(0, 60) : line;
}

function spawnProbe(
  command: string,
  args: string[],
  options: { timeoutMs: number; env: NodeJS.ProcessEnv; shell: boolean },
): Promise<HostProbeResult> {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let settled = false;
    const append = (chunk: Buffer) => {
      if (output.length >= MAX_PROBE_OUTPUT_CHARS) return;
      output += chunk.toString();
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        env: options.env,
        shell: options.shell,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve({ status: null, output, timedOut });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
      }
    }, options.timeoutMs);
    timer.unref?.();
    const settle = (status: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, output, timedOut });
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.once("error", () => settle(null));
    child.once("close", (status) => settle(status));
  });
}

async function probeTool(
  probe: ToolProbe,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  run: HostProbeRunner,
): Promise<HostToolFacts | null> {
  const executable = resolveOnPath(probe.command, env, platform);
  if (!executable) return null;
  const result = await run(executable, probe.args, {
    timeoutMs: probe.timeoutMs ?? PROBE_TIMEOUT_MS,
    env,
    
    shell: platform === "win32" && /\.(?:cmd|bat)$/i.test(executable),
  });
  return {
    version: parseToolVersion(probe.name, result.output, result.status),
    path: executable,
  };
}

function readToolchainEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  const values: Record<string, string> = {};
  for (const key of TOOLCHAIN_ENV_KEYS) {
    const value = env[key];
    if (typeof value === "string" && value.trim()) values[key] = value;
  }
  return values;
}


export async function probeHostFacts(
  options: HostFactsProbeOptions = {},
): Promise<HostFactsSnapshot> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const run = options.run ?? spawnProbe;
  const queue = [...TOOL_PROBES];
  const found = new Map<string, HostToolFacts | null>();
  await Promise.all(
    Array.from({ length: Math.min(MAX_PARALLEL_PROBES, queue.length) }, async () => {
      for (let probe = queue.shift(); probe; probe = queue.shift()) {
        try {
          found.set(probe.name, await probeTool(probe, env, platform, run));
        } catch {
          
          found.set(probe.name, null);
        }
      }
    }),
  );
  const tools: Record<string, HostToolFacts | null> = {};
  for (const probe of TOOL_PROBES) tools[probe.name] = found.get(probe.name) ?? null;
  return { probedAt: options.now?.() ?? Date.now(), tools, env: readToolchainEnvironment(env) };
}






export async function ensureHostFacts(
  options: HostFactsProbeOptions = {},
): Promise<HostFactsSnapshot | null> {
  const now = options.now?.() ?? Date.now();
  if (snapshot && now - snapshot.probedAt < SNAPSHOT_TTL_MS) return snapshot;
  if (inflight) return inflight;
  if (!hostFactsEnabled(options.env ?? process.env)) return snapshot;
  inflight = probeHostFacts(options)
    .then((facts) => {
      snapshot = facts;
      return facts;
    })
    .catch((error: unknown) => {
      logger.debug({ err: error }, "Host toolchain probe skipped");
      return snapshot;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
