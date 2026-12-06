export type BashCommandRisk = "read" | "write";

export interface BashInvocation {
  command: string;
  subcommand: string | null;
  
  pattern: string;
  risk: BashCommandRisk;
}

const READ_COMMANDS = new Set([
  "cat",
  "head",
  "tail",
  "rg",
  "grep",
  "find",
  "ls",
  "wc",
  "sort",
  "uniq",
  "tr",
  "cut",
  "awk",
  "echo",
  "printf",
  "basename",
  "dirname",
  "realpath",
  "file",
  "stat",
  "du",
  "date",
  "env",
  "which",
  "pwd",
  "id",
  "uname",
]);

const WRITE_COMMANDS = new Set([
  "rm",
  "mv",
  "cp",
  "mkdir",
  "rmdir",
  "touch",
  "chmod",
  "chown",
  "ln",
  "sed",
  "tee",
  "xargs",
  "npm",
  "npx",
  "yarn",
  "pnpm",
  "bun",
  "node",
  "deno",
  "python",
  "python3",
  "ruby",
  "go",
  "cargo",
  "rustc",
  "make",
  "cmake",
  "gradle",
  "mvn",
  "curl",
  "wget",
  "docker",
  "podman",
  "kubectl",
  "helm",
  "ssh",
  "scp",
  "rsync",
]);

const READ_SUBCOMMANDS: Record<string, ReadonlySet<string>> = {
  git: new Set([
    "diff",
    "log",
    "show",
    "status",
    "branch",
    "blame",
    "ls-files",
    "ls-tree",
    "rev-parse",
    "rev-list",
    "describe",
    "shortlog",
    "tag",
  ]),
  docker: new Set([
    "ps",
    "images",
    "inspect",
    "logs",
    "top",
    "version",
    "info",
  ]),
  npm: new Set(["view", "ls", "list", "outdated", "doctor", "prefix", "root"]),
  npx: new Set(["--version"]),
  kubectl: new Set([
    "get",
    "describe",
    "logs",
    "top",
    "version",
    "cluster-info",
    "api-resources",
    "api-versions",
  ]),
};

const WRITE_SUBCOMMANDS: Record<string, ReadonlySet<string>> = {
  git: new Set([
    "add",
    "commit",
    "push",
    "pull",
    "fetch",
    "merge",
    "rebase",
    "reset",
    "clean",
    "checkout",
    "switch",
    "cherry-pick",
    "revert",
    "apply",
    "am",
    "clone",
    "init",
    "remote",
  ]),
  docker: new Set([
    "run",
    "build",
    "exec",
    "cp",
    "rm",
    "rmi",
    "pull",
    "push",
    "compose",
    "create",
    "start",
    "stop",
  ]),
  npm: new Set([
    "install",
    "ci",
    "run",
    "exec",
    "publish",
    "uninstall",
    "update",
    "test",
    "start",
    "build",
  ]),
  npx: new Set(["create", "exec"]),
  kubectl: new Set([
    "apply",
    "delete",
    "create",
    "patch",
    "replace",
    "scale",
    "rollout",
    "exec",
    "port-forward",
  ]),
};

const SUBCOMMAND_COMMANDS = new Set([
  "git",
  "docker",
  "npm",
  "npx",
  "yarn",
  "pnpm",
  "kubectl",
  "helm",
  "go",
]);





export function splitBashCommands(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];

    if (inSingle) {
      current += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      current += ch;
      if (ch === '"') inDouble = false;
      continue;
    }

    if (ch === "'") {
      current += ch;
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      current += ch;
      inDouble = true;
      continue;
    }

    if (ch === "|" && i + 1 < command.length && command[i + 1] === "|") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      i++;
      continue;
    }

    if (ch === "|") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }

    if (ch === "&" && i + 1 < command.length && command[i + 1] === "&") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      i++;
      continue;
    }

    if (ch === ";") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }

    current += ch;
  }

  if (current.trim()) segments.push(current.trim());
  return segments;
}






const NETWORK_COMMANDS = new Set([
  "curl", "wget", "http", "https", "httpie", "aria2c", "axel",
  "nc", "ncat", "netcat", "telnet", "ssh", "scp", "sftp", "ftp", "rsync",
  "dig", "nslookup", "host", "ping", "traceroute",
]);

export function isNetworkCommand(token: string | undefined): boolean {
  if (!token) return false;
  return NETWORK_COMMANDS.has(normalizeCommandName(token));
}

function normalizeCommandName(token: string): string {
  let cmd = token;
  const lastSlash = cmd.lastIndexOf("/");
  if (lastSlash >= 0) cmd = cmd.substring(lastSlash + 1);
  return cmd;
}

function extractSubcommand(
  command: string,
  tokens: string[],
  commandIndex: number,
): string | null {
  if (!SUBCOMMAND_COMMANDS.has(command)) return null;

  let idx = commandIndex + 1;
  while (idx < tokens.length && tokens[idx].startsWith("-")) {
    idx++;
  }
  if (idx >= tokens.length) return null;
  return tokens[idx];
}

function classifyInvocation(
  command: string,
  subcommand: string | null,
): BashCommandRisk {
  if (command === "git" && subcommand === "remote") return "write";
  if (command === "git" && subcommand === "config") return "write";
  if (command === "git" && subcommand === "stash") return "write";

  if (subcommand) {
    const readSubs = READ_SUBCOMMANDS[command];
    if (readSubs?.has(subcommand)) return "read";
    const writeSubs = WRITE_SUBCOMMANDS[command];
    if (writeSubs?.has(subcommand)) return "write";
  }

  if (READ_COMMANDS.has(command)) return "read";
  if (WRITE_COMMANDS.has(command)) return "write";
  if (SUBCOMMAND_COMMANDS.has(command)) return subcommand ? "write" : "read";
  return "write";
}

function parseSegment(segment: string): BashInvocation | null {
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
    idx++;
  }
  if (idx >= tokens.length) return null;

  const command = normalizeCommandName(tokens[idx]);
  const subcommand = extractSubcommand(command, tokens, idx);
  const risk = classifyInvocation(command, subcommand);
  const pattern = subcommand ? `${command}:${subcommand}` : command;

  return { command, subcommand, pattern, risk };
}

export function parseBashInvocations(command: string): BashInvocation[] {
  return splitBashCommands(command)
    .map(parseSegment)
    .filter((invocation): invocation is BashInvocation => invocation !== null);
}



export function bashUsesInspectionCapacity(command: string): boolean {
  if (!command.trim() || /[$`\\\n\r<>()[\]{}#]/.test(command) || /(?<!&)&(?!&)/.test(command)) return false;
  const allowed = new Set(["cd", "rg", "grep", "head", "tail", "cat", "wc", "ls", "pwd", "find", "git", "sed"]);
  return splitBashCommands(command).every(segment => {
    const tokens = segment.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
    const executable = tokens[0] ?? "";
    if (executable.includes("/") && !/^\/(?:usr\/)?bin\/[^/]+$/.test(executable)) return false;
    const name = normalizeCommandName(executable);
    if (!allowed.has(name)) return false;
    const args = tokens.slice(1).map(token => token.replace(/^["']|["']$/g, ""));
    if (name === "rg" && args.some(arg => /^--(?:pre|hostname-bin)(?:=|$)/.test(arg))) return false;
    if (name === "find" && args.some(arg => /^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(arg))) return false;
    if (name === "sed" && !(args[0] === "-n" && /^\d+(?:,\d+)?p$/.test(args[1] ?? "") &&
        args.length >= 3 && args.slice(2).every(arg => !arg.startsWith("-")))) return false;
    if (name === "git") {
      let index = 0;
      while (args[index] === "--no-pager" || args[index] === "--no-optional-locks" || args[index] === "-C") {
        index += args[index] === "-C" ? 2 : 1;
      }
      const subcommand = args[index];
      if (!["status", "diff", "log", "show", "rev-parse", "ls-files", "ls-tree"].includes(subcommand)) return false;
      if (args.slice(index + 1).some(arg => /^--(?:output|ext-diff|textconv|exec-path)(?:=|$)/.test(arg))) return false;
    }
    
    return !tokens.some(token => (token.match(/'/g)?.length ?? 0) % 2 || (token.match(/"/g)?.length ?? 0) % 2);
  });
}



export function bashUsesCpuCapacity(command: string): boolean {
  return splitBashCommands(command).some(segment => {
    const tokens = segment.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
    let index = 0;
    while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")) index++;
    let name = normalizeCommandName(tokens[index++] ?? "");
    while (["env", "npx", "cross-env", "cross-env-shell"].includes(name)) {
      while (/^-|^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")) index++;
      name = normalizeCommandName(tokens[index++] ?? "");
    }
    if (["vitest", "jest", "tsc", "eslint", "rustc", "make", "cmake", "gradle", "gradlew", "mvn", "mvnw"].includes(name)) return true;
    if (["cargo", "go"].includes(name)) return ["test", "build", "check", "clippy", "bench"].includes(tokens[index]);
    if (["npm", "pnpm", "yarn", "bun"].includes(name)) {
      while (tokens[index]?.startsWith("-")) {
        const flag = tokens[index++];
        if (["--prefix", "--cwd", "--workspace", "-w", "-C", "--filter"].includes(flag)) index++;
      }
      if (["run", "run-script", "exec"].includes(tokens[index])) index++;
      return /^(?:test|build|typecheck|lint|check|bench)(?::|$)/.test(tokens[index] ?? "") ||
        ["vitest", "jest", "tsc", "eslint"].includes(tokens[index]);
    }
    return name === "node" && /(?:^|\/)(?:vitest(?:\.mjs)?|tsc(?:\.js)?|eslint(?:\.js)?|runtime-sidecar-cargo\.mjs)$/.test(tokens[index] ?? "");
  });
}

export function bashPermissionPatterns(command: string): string[] {
  const invocations = parseBashInvocations(command);
  if (invocations.length === 0) return ["*"];
  const patterns = new Set<string>();
  for (const invocation of invocations) {
    patterns.add(invocation.pattern);
    patterns.add(invocation.risk);
  }
  patterns.add("*");
  return [...patterns];
}

export function bashPermissionSummary(command: string): string {
  const invocations = parseBashInvocations(command);
  if (invocations.length === 0) return "*";
  return invocations.map((invocation) => invocation.pattern).join(" | ");
}


const GIT_GLOBAL_OPTIONS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--config-env",
]);


const STASH_READ_SUBCOMMANDS = new Set(["list", "show"]);

const HELP_FLAGS = new Set(["-h", "--help"]);


export type GitDiscardSubcommand = "stash" | "reset" | "clean" | "restore";








export function discardedGitSubcommands(command: string): Set<GitDiscardSubcommand> {
  const found = new Set<GitDiscardSubcommand>();
  for (const segment of splitBashCommands(command)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    const gitIndex = tokens.findIndex((token) => normalizeCommandName(token) === "git");
    if (gitIndex < 0) continue;

    let index = gitIndex + 1;
    while (index < tokens.length && tokens[index].startsWith("-"))
      index += GIT_GLOBAL_OPTIONS_WITH_VALUE.has(tokens[index]) ? 2 : 1;
    const subcommand = tokens[index];
    if (!subcommand) continue;
    const args = tokens.slice(index + 1);
    
    if (args.length > 0 && args.every((arg) => HELP_FLAGS.has(arg))) continue;

    if (subcommand === "stash") {
      
      const action = args.find((arg) => !arg.startsWith("-"));
      if (!action || !STASH_READ_SUBCOMMANDS.has(action)) found.add("stash");
    } else if (subcommand === "reset") {
      if (args.some((arg) => ["--hard", "--keep", "--merge"].includes(arg))) found.add("reset");
    } else if (subcommand === "clean") {
      if (args.some((arg) => arg === "--dry-run" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(arg))) continue;
      if (args.some((arg) => arg === "--force" || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(arg))) found.add("clean");
    } else if (subcommand === "restore") {
      found.add("restore");
    }
  }
  return found;
}

export function gitCommandDiscardsLocalChanges(command: string): boolean {
  return discardedGitSubcommands(command).size > 0;
}


export function hasBackgroundBashOperator(command: string): boolean {
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (char === "\\" && quote !== "'") {
      i++;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (
      char === "&" &&
      command[i + 1] !== "&" &&
      command[i + 1] !== ">" &&
      !["&", ">", "|"].includes(command[i - 1])
    )
      return true;
  }
  return false;
}
