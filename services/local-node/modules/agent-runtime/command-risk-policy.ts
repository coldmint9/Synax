









export type CommandRisk =
  
  | "read"
  
  | "write"
  
  | "execute"
  
  | "unknown"
  
  | "sensitive"
  
  | "network"
  
  | "destructive"
  
  | "privileged";

export interface CommandAssessment {
  risk: CommandRisk;
  
  reason: string;
  
  paths: string[];
  
  chdir?: string | null;
  
  nested?: string[][];
  
  script?: string;
}


export const HARD_RISKS: ReadonlySet<CommandRisk> = new Set([
  "sensitive", "network", "destructive", "privileged",
]);

export const JUDGEABLE_RISKS: ReadonlySet<CommandRisk> = new Set(["execute", "unknown"]);

const RISK_RANK: Record<CommandRisk, number> = {
  read: 0, write: 1, unknown: 2, execute: 2,
  sensitive: 3, network: 3, destructive: 3, privileged: 3,
};

export function riskRank(risk: CommandRisk): number {
  return RISK_RANK[risk];
}

const assess = (risk: CommandRisk, reason: string, paths: string[] = []): CommandAssessment =>
  ({ risk, reason, paths });



interface ParsedArgs {
  flags: string[];
  values: Map<string, string[]>;
  positionals: string[];
}





function parseArgs(args: readonly string[], valued: ReadonlySet<string> = new Set()): ParsedArgs {
  const flags: string[] = [];
  const values = new Map<string, string[]>();
  const positionals: string[] = [];
  const add = (name: string, value: string) => values.set(name, [...(values.get(name) ?? []), value]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq < 0 ? arg : arg.slice(0, eq);
      flags.push(name);
      if (eq >= 0) add(name, arg.slice(eq + 1));
      else if (valued.has(name) && i + 1 < args.length) add(name, args[++i]);
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      if (/^-\d+$/.test(arg)) {
        flags.push(arg);
        continue;
      }
      for (let j = 1; j < arg.length; j++) {
        const name = `-${arg[j]}`;
        flags.push(name);
        if (valued.has(name)) {
          const rest = arg.slice(j + 1);
          if (rest) add(name, rest);
          else if (i + 1 < args.length) add(name, args[++i]);
          break;
        }
      }
      continue;
    }
    positionals.push(arg);
  }
  return { flags, values, positionals };
}

const has = (parsed: ParsedArgs, ...names: string[]) => names.some((name) => parsed.flags.includes(name));
const valuesOf = (parsed: ParsedArgs, ...names: string[]) => names.flatMap((name) => parsed.values.get(name) ?? []);
const set = (...items: string[]) => new Set(items);




const READ_FILE_PROGRAMS: Record<string, ReadonlySet<string>> = {
  cat: set(), tac: set(), nl: set("-b", "-s", "-w", "-v", "-i"), rev: set(),
  head: set("-n", "-c", "--lines", "--bytes"), tail: set("-n", "-c", "--lines", "--bytes", "-s"),
  ls: set("-I", "--ignore", "-w", "--width", "--sort", "--format", "--time-style", "--color"),
  wc: set(), stat: set("-f", "-c", "--format", "--printf", "-t"), file: set("-m", "-e", "-F"),
  du: set("-d", "--max-depth", "-B", "--block-size", "--exclude"), df: set(),
  tree: set("-L", "-I", "-P", "--charset", "--filelimit"), realpath: set("--relative-to", "--relative-base"),
  readlink: set(), md5: set(), md5sum: set(), shasum: set("-a"), sha1sum: set(), sha256sum: set(),
  sha512sum: set(), cksum: set(), b2sum: set(), od: set("-t", "-N", "-j", "-A", "-w"),
  hexdump: set("-n", "-s", "-e", "-f"), strings: set("-n", "-t", "-e"), diff: set("-U", "-C", "--label", "-I", "-x", "-X"),
  cmp: set("-n", "-i"), comm: set(), less: set(), more: set(), column: set("-s", "-c", "-t", "-o"),
  fold: set("-w"), fmt: set("-w"), paste: set("-d"), expand: set("-t"), unexpand: set("-t"),
  cut: set("-d", "-f", "-c", "-b"), join: set("-t", "-1", "-2", "-o"), look: set(),
};

const NO_PATH_PROGRAMS = new Set([
  "echo", "printf", "pwd", "whoami", "id", "groups", "uname", "true", "false", ":",
  "test", "[", "[[", "basename", "dirname", "seq", "sleep", "which", "whereis", "type",
  "locale", "nproc", "uptime", "sw_vers", "arch", "tty", "cal", "expr", "ps", "pgrep",
  "lsof", "free", "vm_stat", "wait", "jobs", "tput", "getconf", "umask", "ulimit",
  "hash", "unset", "pbcopy", "pbpaste", "clear", "tr", "logname", "users", "w", "who",
  "iostat", "netstat", "ifconfig", "system_profiler", "shopt", "history",
]);

const TOOLCHAINS = new Set([
  "node", "npm", "npx", "pnpm", "yarn", "bun", "deno", "python", "python3", "pip", "pip3",
  "uv", "ruby", "gem", "go", "cargo", "rustc", "rustup", "java", "javac", "mvn", "gradle",
  "git", "docker", "podman", "kubectl", "gcc", "g++", "clang", "make", "cmake", "tsc", "swift",
  "xcodebuild", "brew", "gh", "perl", "php", "dotnet", "flutter", "dart", "bash", "zsh",
  "sh", "vitest", "jest", "eslint", "prettier", "tsx", "vite", "pytest", "ruff", "jq",
]);
const VERSION_FLAGS = new Set(["--version", "-V", "version", "--help", "-h", "help"]);
const SHORT_VERSION_TOOLS = new Set(["node", "npm", "pnpm", "yarn", "bun", "deno"]);

const NETWORK_PROGRAMS = new Set([
  "curl", "wget", "ssh", "scp", "sftp", "ftp", "rsync", "nc", "ncat", "netcat", "telnet",
  "socat", "ping", "dig", "nslookup", "host", "traceroute", "mtr", "whois", "http", "https",
  "httpie", "xh", "aria2c", "axel", "gh", "glab", "hub", "aws", "gcloud", "gsutil", "az",
  "kubectl", "helm", "terraform", "pulumi", "vercel", "netlify", "fly", "flyctl", "heroku",
  "firebase", "ngrok", "wrangler", "ollama", "nmap",
]);
const PRIVILEGED_PROGRAMS = new Set([
  "sudo", "su", "doas", "pkexec", "osascript", "launchctl", "systemctl", "service", "chown",
  "chgrp", "mount", "umount", "diskutil", "mkfs", "fdisk", "parted", "hdiutil", "shutdown",
  "reboot", "halt", "passwd", "useradd", "userdel", "usermod", "visudo", "spctl", "csrutil",
  "nvram", "pmset", "networksetup", "dscl", "iptables", "pfctl", "chflags",
]);
const DESTRUCTIVE_PROGRAMS = new Set([
  "rm", "unlink", "shred", "srm", "dd", "truncate", "kill", "killall", "pkill", "wipefs",
]);

const EXECUTE_PROGRAMS = new Set([
  "node", "deno", "ruby", "perl", "php", "java", "javac", "tsx", "ts-node", "vitest", "jest",
  "mocha", "ava", "tsc", "eslint", "prettier", "biome", "ruff", "black", "isort", "mypy",
  "pyright", "pytest", "tox", "nox", "rspec", "phpunit", "vite", "webpack", "rollup",
  "esbuild", "turbo", "nx", "lerna", "playwright", "cypress", "make", "cmake", "ninja",
  "meson", "gradle", "gradlew", "mvn", "mvnw", "ant", "bazel", "xcodebuild", "swift",
  "swiftc", "dotnet", "flutter", "dart", "rustc", "gcc", "g++", "clang", "clang++", "cc",
  "c++", "go", "cargo", "electron", "electron-forge", "storybook", "next", "nuxt", "astro",
  "svelte-kit", "ng", "vue-cli-service", "stylelint", "markdownlint", "shellcheck",
  "golangci-lint", "spotless", "ktlint", "clippy-driver", "watch", "entr", "nodemon",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);

const PAGER_NAMES = new Set(["PAGER", "GIT_PAGER", "MANPAGER"]);

const INERT_ENV = /^(?:LANG|LC_\w+|TZ|NO_COLOR|FORCE_COLOR|CLICOLOR(?:_FORCE)?|COLUMNS|LINES|TERM|CI|DEBUG|NODE_ENV|RUST_BACKTRACE|RUST_LOG|LOG_LEVEL|VERBOSE|PAGER|GIT_PAGER|LESS|MANPAGER|TMPDIR|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|NODE_NO_WARNINGS|VITEST_\w+|JEST_\w+)$/;
const SECRET_NAME = /TOKEN|SECRET|PASS|KEY|CRED|AUTH|COOKIE|SESSION|PRIVATE/i;






export function assessAssignment(assignment: string): CommandAssessment | null {
  const name = assignment.slice(0, assignment.indexOf("="));
  if (PAGER_NAMES.has(name) && !/^(?:cat|less|more)?$/.test(assignment.slice(name.length + 1)))
    return assess("execute", `${name} selects a program to run`);
  if (INERT_ENV.test(name) || !/^[A-Z_][A-Z0-9_]*$/i.test(name)) return null;
  return assess("execute", `environment variable ${name} may change what programs load or run`);
}



function grepLike(command: string, args: readonly string[]): CommandAssessment {
  const rg = command === "rg";
  const valued = rg
    ? set("-e", "--regexp", "-f", "--file", "-g", "--glob", "--iglob", "-t", "--type", "-T",
        "--type-not", "--type-add", "-m", "--max-count", "-A", "-B", "-C", "--context", "-M",
        "--max-columns", "-j", "--threads", "-d", "--max-depth", "--sort", "--sortr", "--color",
        "--colors", "-r", "--replace", "--max-filesize", "--path-separator", "-E", "--encoding",
        "--pre", "--pre-glob", "--ignore-file", "--engine", "--hostname-bin", "--dfa-size-limit",
        "--regex-size-limit", "--context-separator", "--field-match-separator")
    : set("-e", "--regexp", "-f", "--file", "-m", "--max-count", "-A", "-B", "-C", "--context",
        "--include", "--exclude", "--exclude-dir", "--exclude-from", "-d", "-D", "--label", "--color", "--colour");
  const parsed = parseArgs(args, valued);
  if (has(parsed, "--pre", "--hostname-bin"))
    return assess("execute", `${command} --pre/--hostname-bin runs another program`);
  const paths = [...valuesOf(parsed, "-f", "--file", "--ignore-file", "--exclude-from")];
  const explicitPattern = has(parsed, "-e", "--regexp", "-f", "--file") || (rg && has(parsed, "--files", "--type-list"));
  paths.push(...parsed.positionals.slice(explicitPattern ? 0 : 1));
  if (rg && has(parsed, "-L", "--follow"))
    return assess("unknown", "rg --follow reads through symbolic links that may leave the workspace", paths);
  if (!rg && has(parsed, "-R", "--dereference-recursive"))
    return assess("unknown", `${command} -R reads through symbolic links that may leave the workspace`, paths);
  return assess("read", `${command} searches files`, paths);
}

const SED_SAFE_COMMAND = /^\s*(?:(?:\d+|\$|\/(?:[^/\\]|\\.)*\/)(?:\s*,\s*(?:\d+|\$|\/(?:[^/\\]|\\.)*\/))?)?\s*!?\s*(?:[pdqP=nNgGhHxlz]|s(.)(?:(?!\1)[^\\]|\\.)*\1(?:(?!\1)[^\\]|\\.)*\1[gpiImM0-9]*|y(.)(?:(?!\2).)*\2(?:(?!\2).)*\2)?\s*$/;


function sedScriptIsInert(script: string): boolean {
  return script.split(/[;\n]/).every((part) => SED_SAFE_COMMAND.test(part.replace(/[{}]/g, "")));
}

function sed(args: readonly string[]): CommandAssessment {
  const parsed = parseArgs(args, set("-e", "--expression", "-f", "--file", "-l", "--line-length"));
  const scripts = valuesOf(parsed, "-e", "--expression");
  const operands = [...parsed.positionals];
  if (!scripts.length && !has(parsed, "-f", "--file")) scripts.push(operands.shift() ?? "");
  const paths = [...valuesOf(parsed, "-f", "--file"), ...operands];
  if (has(parsed, "-f", "--file") || !scripts.every(sedScriptIsInert))
    return assess("execute", "sed script may write files or run commands", paths);
  const inPlace = parsed.flags.some((flag) => flag === "-i" || flag === "--in-place") ||
    args.some((arg) => /^-i.+|^--in-place=/.test(arg));
  return inPlace ? assess("write", "sed -i edits files in place", paths) : assess("read", "sed prints transformed text", paths);
}

function awk(command: string, args: readonly string[]): CommandAssessment {
  const parsed = parseArgs(args, set("-F", "-v", "-f", "--field-separator", "--assign", "--file"));
  const operands = [...parsed.positionals];
  const program = has(parsed, "-f", "--file") ? null : operands.shift() ?? "";
  const paths = [...valuesOf(parsed, "-f", "--file"), ...operands.filter((operand) => !/^\w+=/.test(operand))];
  if (program === null || /\bsystem\s*\(|\|\s*getline|getline\s*<|\bprint[f]?\b[^;}]*[>|]|\bclose\s*\(|\bfflush\b/.test(program))
    return assess("execute", `${command} program may run commands or write files`, paths);
  return assess("read", `${command} processes text`, paths);
}

function find(args: readonly string[]): CommandAssessment {
  const paths: string[] = [];
  const nested: string[][] = [];
  let index = 0;
  let follows = false;
  while (["-H", "-L", "-P"].includes(args[index])) follows ||= args[index++] === "-L";
  while (index < args.length && !/^[-(!]/.test(args[index])) paths.push(args[index++]);
  if (!paths.length) paths.push(".");
  let risk: CommandRisk = "read";
  let reason = "find lists files";
  for (; index < args.length; index++) {
    const arg = args[index];
    if (["-exec", "-execdir", "-ok", "-okdir"].includes(arg)) {
      const end = args.findIndex((value, i) => i > index && (value === ";" || value === "+"));
      nested.push(args.slice(index + 1, end < 0 ? args.length : end));
      index = end < 0 ? args.length : end;
    } else if (arg === "-delete") {
      return assess("destructive", "find -delete removes files", paths);
    } else if (["-fprint", "-fprint0", "-fls"].includes(arg)) {
      risk = "write";
      reason = `find ${arg} writes a file`;
      paths.push(args[++index] ?? "");
    } else if (arg === "-fprintf") {
      risk = "write";
      reason = "find -fprintf writes a file";
      paths.push(args[++index] ?? "");
      index++;
    } else if (["-newer", "-anewer", "-cnewer", "-samefile"].includes(arg)) {
      paths.push(args[++index] ?? "");
    } else if (arg === "-follow") follows = true;
  }
  if (follows) return { ...assess("unknown", "find -L follows symbolic links that may leave the workspace", paths), nested };
  return { ...assess(risk, reason, paths), nested };
}

const XARGS_VALUED = set("-I", "-n", "-P", "-L", "-s", "-d", "-E", "-a", "--max-args", "--max-procs",
  "--max-lines", "--delimiter", "--arg-file", "--replace", "--eof");

function xargs(args: readonly string[]): CommandAssessment {
  const start = commandStart(args, XARGS_VALUED);
  const parsed = parseArgs(args.slice(0, start), XARGS_VALUED);
  const inner = args.slice(start);
  
  return {
    ...assess("unknown", "xargs runs a command on operands read from input", valuesOf(parsed, "-a", "--arg-file")),
    nested: [inner.length ? inner : ["echo"]],
  };
}


function commandStart(args: readonly string[], valued: ReadonlySet<string>): number {
  let index = 0;
  while (index < args.length && args[index].startsWith("-") && args[index] !== "-") {
    if (args[index] === "--") return index + 1;
    const name = args[index].includes("=") ? "" : args[index];
    index += valued.has(name) ? 2 : 1;
  }
  return index;
}


function wrapper(command: string, args: readonly string[]): CommandAssessment {
  const valued: Record<string, ReadonlySet<string>> = {
    env: set("-u", "--unset", "-C", "--chdir", "-S", "--split-string"),
    timeout: set("-s", "--signal", "-k", "--kill-after"),
    nice: set("-n", "--adjustment"),
    stdbuf: set("-i", "-o", "-e"),
    time: set("-f", "--format", "-o", "--output"),
    command: set(), builtin: set(), exec: set("-a"), nohup: set(), caffeinate: set("-t", "-w"),
  };
  let start = commandStart(args, valued[command] ?? set());
  const options = parseArgs(args.slice(0, start), valued[command] ?? set());
  if (command === "command" && has(options, "-v", "-V")) return assess("read", "command -v locates a program");
  if (command === "env" && has(options, "-S", "--split-string"))
    return assess("unknown", "env -S splits a command string");
  if (command === "timeout") start++;
  const nested: string[] = [];
  const findings: CommandAssessment[] = [];
  let index = start;
  for (; index < args.length && command === "env" && /^[A-Za-z_]\w*=/.test(args[index]); index++) {
    const finding = assessAssignment(args[index]);
    if (finding) findings.push(finding);
  }
  nested.push(...args.slice(index));
  if (!nested.length) {
    if (command === "env") return assess("sensitive", "env prints every environment variable, including secrets");
    return assess("read", `${command} without a command does nothing`);
  }
  const paths = [...valuesOf(options, "-C", "--chdir"), ...valuesOf(options, "-o", "--output")];
  const worst = findings.sort((a, b) => riskRank(b.risk) - riskRank(a.risk))[0];
  return { ...(worst ?? assess("read", `${command} runs another command`)), paths, nested: [nested] };
}

function shell(command: string, args: readonly string[]): CommandAssessment {
  const parsed = parseArgs(args, set("-o", "+o", "-O", "+O", "--rcfile", "--init-file"));
  if (has(parsed, "-c")) {
    const [script, ...rest] = parsed.positionals;
    if (rest.some((arg) => arg.includes("\u0001"))) return assess("unknown", `${command} -c with computed arguments`);
    return { ...assess("read", `${command} -c runs a command string`), script: script ?? "" };
  }
  if (parsed.positionals.length) return assess("execute", `${command} runs a script file`, [parsed.positionals[0]]);
  return assess("execute", `${command} runs commands read from input`);
}

function interpreter(command: string, args: readonly string[]): CommandAssessment {
  const parsed = parseArgs(args, set("-m", "-c", "-e", "-p", "-r", "--require", "--import", "--eval", "--print",
    "-W", "-X", "--loader", "--input-type", "--env-file"));
  const module = valuesOf(parsed, "-m")[0];
  if (module === "pip" || module === "pip3") return packageManager("pip", parsed.positionals);
  if (module === "http.server" || module === "SimpleHTTPServer")
    return assess("network", `${command} -m ${module} starts a network server`);
  if (module === "venv") return assess("write", `${command} -m venv creates a virtual environment`, parsed.positionals);
  const code = valuesOf(parsed, "-c", "-e", "--eval", "-p", "--print")[0];
  if (code !== undefined) return assess("execute", `${command} runs inline code`);
  if (module) return assess("execute", `${command} runs module ${module}`);
  const script = parsed.positionals[0];
  return assess("execute", script ? `${command} runs ${script}` : `${command} runs code from input`, script ? [script] : []);
}

const NPM_READ = set("ls", "list", "ll", "la", "root", "prefix", "bin", "help", "explain", "why", "query", "fund");
const NPM_NETWORK = set("install", "i", "in", "ins", "inst", "insta", "instal", "isnt", "isnta", "isntal", "ci", "add",
  "update", "up", "upgrade", "udpate", "uninstall", "un", "unlink", "remove", "rm", "r", "publish", "unpublish",
  "deprecate", "login", "logout", "adduser", "add-user", "view", "info", "show", "v", "outdated", "audit",
  "search", "s", "se", "find", "dist-tag", "owner", "access", "token", "team", "org", "doctor", "ping", "star",
  "unstar", "stars", "whoami", "init", "create", "innit", "dedupe", "ddp", "install-test", "it", "cit",
  "install-ci-test", "dlx", "fetch", "import", "patch", "approve-builds", "dl", "x");
const NPM_EXECUTE = set("run", "run-script", "rum", "urn", "test", "t", "tst", "start", "stop", "restart",
  "exec", "build", "rebuild", "rb", "pack", "link", "ln", "prune", "version", "pkg");


function packageManager(command: string, args: readonly string[]): CommandAssessment {
  const valued = set("--prefix", "-C", "--cwd", "--dir", "-w", "--workspace", "--filter", "-F", "--registry", "--cache");
  const start = commandStart(args, valued);
  const options = parseArgs(args.slice(0, start), valued);
  const sub = args[start];
  const rest = args.slice(start + 1);
  const paths = valuesOf(options, "--prefix", "-C", "--cwd", "--dir");
  const result = (risk: CommandRisk, reason: string) => assess(risk, reason, paths);
  if (sub === undefined) {
    if (has(options, "-v", "--version", "-h", "--help")) return result("read", `${command} prints its version`);
    return command === "yarn" || command === "bun" ? result("network", `${command} installs dependencies`) : result("read", `${command} prints usage`);
  }
  if (command === "pip" || command === "pip3") {
    if (["list", "show", "freeze", "check", "help", "debug", "inspect"].includes(sub)) return result("read", `pip ${sub} inspects installed packages`);
    return result("network", `pip ${sub} changes or downloads packages`);
  }
  if (command === "uv") {
    if (sub === "run") return result("execute", "uv run executes a project command");
    if (sub === "pip") return packageManager("pip", rest);
    if (["tree", "version", "help"].includes(sub) || (sub === "python" && rest[0] === "list" && rest.includes("--only-installed")))
      return result("read", `uv ${sub} inspects the project`);
    return result("network", `uv ${sub} resolves or installs packages`);
  }
  if (command === "brew" || command === "gem" || command === "bundle" || command === "poetry" || command === "pipenv" || command === "conda" || command === "composer") {
    if (["list", "ls", "info", "--prefix", "config", "show", "env", "which", "help"].includes(sub))
      return result("read", `${command} ${sub} inspects installed packages`);
    if (["run", "exec", "test"].includes(sub)) return result("execute", `${command} ${sub} runs project code`);
    return result("network", `${command} ${sub} changes or downloads packages`);
  }
  if (sub === "config") {
    return ["get", "list", "ls"].includes(rest[0] ?? "list")
      ? result("read", `${command} config ${rest[0] ?? "list"} reads configuration`)
      : result("privileged", `${command} config ${rest[0]} changes user configuration`);
  }
  if (sub === "pm" && command === "bun") return result(rest[0] === "ls" || rest[0] === "bin" ? "read" : "network", `bun pm ${rest[0] ?? ""}`.trim());
  if (sub === "store" || sub === "cache") return result(rest[0] === "path" || rest[0] === "dir" || rest[0] === "ls" ? "read" : "destructive", `${command} ${sub} ${rest[0] ?? ""}`.trim());
  if (sub === "version" && rest.length === 0) return result("read", `${command} version prints versions`);
  if (NPM_READ.has(sub)) return result("read", `${command} ${sub} inspects the project`);
  if (NPM_NETWORK.has(sub)) return result("network", `${command} ${sub} contacts the package registry`);
  if (NPM_EXECUTE.has(sub)) return result("execute", `${command} ${sub} runs project scripts`);
  if (command === "yarn" && sub === "workspace") return result("execute", "yarn workspace runs a workspace command");
  
  if (command === "npm") return result("unknown", `npm ${sub} is not a recognized subcommand`);
  return result("execute", `${command} ${sub} runs a project script or binary`);
}

function npxLike(command: string, args: readonly string[]): CommandAssessment {
  const start = commandStart(args, set("-p", "--package", "-c", "--call"));
  const program = args[start];
  if (!program) return assess("read", `${command} prints usage`);
  return assess("execute", `${command} runs ${program}, downloading it if it is not installed locally`);
}



const GIT_READ = set(
  "status", "log", "show", "diff", "blame", "annotate", "shortlog", "describe", "rev-parse",
  "rev-list", "ls-files", "ls-tree", "cat-file", "show-ref", "for-each-ref", "grep", "merge-base",
  "name-rev", "count-objects", "whatchanged", "cherry", "range-diff", "check-ignore",
  "check-attr", "check-ref-format", "var", "version", "help", "fsck", "verify-commit", "verify-tag",
  "diff-tree", "diff-files", "diff-index", "show-branch", "get-tar-commit-id", "column", "stripspace",
);
const GIT_WRITE = set(
  "add", "commit", "mv", "switch", "merge", "rebase", "cherry-pick", "revert", "am", "init",
  "notes", "bisect", "sparse-checkout", "mergetool", "stage", "commit-tree", "update-index",
  "read-tree", "write-tree", "pack-refs", "maintenance", "rerere", "replace", "repack",
);
const GIT_NETWORK = set(
  "push", "pull", "fetch", "clone", "ls-remote", "send-email", "svn", "p4", "credential",
);
const GIT_GLOBAL_VALUED = set("-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--exec-path", "--super-prefix", "--list-cmds");

function git(args: readonly string[]): CommandAssessment {
  const paths: string[] = [];
  let index = 0;
  for (; index < args.length && args[index].startsWith("-"); index++) {
    const option = args[index];
    const [name, inline] = option.includes("=") ? [option.slice(0, option.indexOf("=")), option.slice(option.indexOf("=") + 1)] : [option, undefined];
    if (name === "-c" || name === "--config-env" || name === "--exec-path")
      return assess("execute", `git ${name} can make git run arbitrary programs`);
    if (GIT_GLOBAL_VALUED.has(name)) {
      const value = inline ?? args[++index] ?? "";
      if (name === "-C" || name === "--git-dir" || name === "--work-tree") paths.push(value);
    } else if (/^-C./.test(option)) paths.push(option.slice(2));
  }
  const sub = args[index];
  const rest = args.slice(index + 1);
  const result = (risk: CommandRisk, reason: string, extra: string[] = []) => assess(risk, reason, [...paths, ...extra]);
  if (sub === undefined) return result("read", "git prints usage");
  if (rest.length && rest.every((arg) => arg === "-h" || arg === "--help")) return result("read", `git ${sub} --help`);
  
  const parsed = parseArgs(rest, set("-n", "--max-count", "--author", "--committer", "--grep", "-S", "-G", "-L",
    "--skip", "--diff-filter", "--output", "-o", "-m", "--message", "-F", "--file", "-b", "-e",
    "--sort", "--points-at", "--contains", "--merged", "--no-merged", "--depth", "--since", "--until"));
  const flags = (...names: string[]) => has(parsed, ...names);
  if (flags("--ext-diff", "--textconv") && ["diff", "log", "show"].includes(sub))
    return result("execute", `git ${sub} --ext-diff/--textconv runs configured external programs`);
  if (flags("--output")) return result("write", `git ${sub} --output writes a file`, valuesOf(parsed, "--output"));
  if (sub === "diff" && flags("--no-index")) return result("read", "git diff --no-index compares files", parsed.positionals);
  if (GIT_READ.has(sub)) return result("read", `git ${sub} reads repository state`);
  if (GIT_NETWORK.has(sub)) return result("network", `git ${sub} contacts a remote repository`);
  switch (sub) {
    case "branch":
      if (flags("-D") || (flags("-d", "--delete") && flags("-f", "--force"))) return result("destructive", "git branch -D deletes a branch with unmerged work");
      if (flags("-d", "--delete", "-m", "-M", "--move", "-c", "-C", "--copy", "-u", "--set-upstream-to", "--unset-upstream", "--edit-description"))
        return result("write", "git branch changes branches");
      return parsed.positionals.length && !flags("--list", "-l", "--contains", "--merged", "--no-merged", "--points-at")
        ? result("write", "git branch creates a branch") : result("read", "git branch lists branches");
    case "tag":
      if (flags("-d", "--delete")) return result("destructive", "git tag -d deletes a tag");
      return parsed.positionals.length && !flags("-l", "--list", "-n", "--contains", "--merged", "--no-merged", "--points-at", "--verify", "-v")
        ? result("write", "git tag creates a tag") : result("read", "git tag lists tags");
    case "stash": {
      const action = parsed.positionals[0];
      if (action === "list" || action === "show") return result("read", `git stash ${action} reads the stash`);
      if (action === "drop" || action === "clear") return result("destructive", `git stash ${action} discards stashed work`);
      return result("destructive", "git stash moves uncommitted work out of the working tree");
    }
    case "remote":
      if (!parsed.positionals.length || parsed.positionals[0] === "get-url") return result("read", "git remote lists remotes");
      if (["show", "update", "prune"].includes(parsed.positionals[0])) return result("network", `git remote ${parsed.positionals[0]} contacts remotes`);
      return result("write", `git remote ${parsed.positionals[0]} changes remote configuration`);
    case "config":
      if (flags("--get", "--get-all", "--get-regexp", "--list", "-l", "--get-urlmatch", "--show-origin", "--show-scope") ||
          ["get", "list"].includes(parsed.positionals[0]) || (parsed.positionals.length === 1 && !flags("--unset", "--unset-all", "--add", "--replace-all", "--remove-section", "--rename-section", "-e", "--edit")))
        return result("read", "git config reads configuration");
      return result("execute", "git config changes settings that can run programs (aliases, hooks, pagers)");
    case "reflog":
      return ["expire", "delete", "drop"].includes(parsed.positionals[0])
        ? result("destructive", `git reflog ${parsed.positionals[0]} discards recovery history`)
        : result("read", "git reflog reads history");
    case "reset":
      return flags("--hard", "--keep", "--merge")
        ? result("destructive", "git reset --hard discards uncommitted changes")
        : result("write", "git reset moves the index or HEAD");
    case "clean":
      return flags("-n", "--dry-run") ? result("read", "git clean --dry-run lists files")
        : result("destructive", "git clean deletes untracked files");
    case "restore":
      return flags("--staged", "-S") && !flags("--worktree", "-W")
        ? result("write", "git restore --staged changes the index")
        : result("destructive", "git restore discards working tree changes");
    case "checkout":
      if (flags("-b", "-B", "--orphan") || (parsed.positionals.length === 1 && !rest.includes("--") && parsed.positionals[0] !== "."))
        return result("write", "git checkout switches branches");
      return result("destructive", "git checkout of paths discards working tree changes");
    case "rm":
      return flags("--cached") ? result("write", "git rm --cached unstages files") : result("destructive", "git rm deletes files");
    case "apply":
      return flags("--check", "--stat", "--numstat", "--summary") && !flags("--apply")
        ? result("read", "git apply --check inspects a patch")
        : result("unknown", "git apply writes the paths named inside the patch");
    case "format-patch":
      return flags("--stdout") ? result("read", "git format-patch --stdout prints patches")
        : result("write", "git format-patch writes patch files", valuesOf(parsed, "-o"));
    case "worktree":
      return parsed.positionals[0] === "list" ? result("read", "git worktree list")
        : parsed.positionals[0] === "remove" || parsed.positionals[0] === "prune" ? result("destructive", `git worktree ${parsed.positionals[0]} deletes a worktree`)
        : result("write", "git worktree adds a working tree", parsed.positionals.slice(1, 2));
    case "submodule":
      return ["status", "summary"].includes(parsed.positionals[0] ?? "status")
        ? result("read", "git submodule status") : result("network", "git submodule may fetch remote repositories");
    case "gc":
    case "prune":
      return result("destructive", `git ${sub} permanently removes unreachable objects`);
    case "filter-branch":
    case "filter-repo":
      return result("destructive", `git ${sub} rewrites history`);
    case "archive":
      return flags("--remote") ? result("network", "git archive --remote")
        : flags("-o", "--output") ? result("write", "git archive writes an archive", valuesOf(parsed, "-o", "--output"))
        : result("read", "git archive prints an archive");
    case "hook":
      return result("execute", "git hook runs repository hooks");
  }
  if (GIT_WRITE.has(sub)) {
    
    return result(["commit", "merge", "rebase", "am", "cherry-pick", "revert"].includes(sub) ? "execute" : "write",
      `git ${sub} changes the repository`);
  }
  return result("unknown", `git ${sub} is not a recognized subcommand (it may be an alias)`);
}



function container(command: string, args: readonly string[]): CommandAssessment {
  const start = commandStart(args, set("-H", "--host", "--context", "-c", "--config", "-l", "--log-level"));
  const sub = args[start];
  const next = args[start + 1];
  if (sub === undefined || VERSION_FLAGS.has(sub)) return assess("read", `${command} prints usage`);
  if (["ps", "images", "inspect", "logs", "version", "info", "top", "port", "history", "diff", "stats", "events"].includes(sub))
    return assess("read", `${command} ${sub} inspects containers`);
  if (sub === "compose" && ["ps", "logs", "config", "ls", "images", "top", "version"].includes(next))
    return assess("read", `${command} compose ${next} inspects services`);
  if (["rm", "rmi", "kill", "prune"].includes(sub) || next === "prune" || next === "rm" || (sub === "compose" && next === "down"))
    return assess("destructive", `${command} ${sub} ${next ?? ""} removes containers, images or data`.trim());
  return assess("network", `${command} ${sub} may pull images, publish ports or run containers`);
}



function tar(args: readonly string[]): CommandAssessment {
  const mode = (args[0] && !args[0].startsWith("-") ? args[0] : "") + args.filter((arg) => /^-[a-zA-Z]+$/.test(arg)).join("");
  const parsed = parseArgs(args[0] && !args[0].startsWith("-") ? args.slice(1) : args, set("-f", "--file", "-C", "--directory", "-T", "--files-from", "-X", "--exclude-from"));
  const archive = [...valuesOf(parsed, "-f", "--file")];
  if (args[0] && !args[0].startsWith("-") && /f/.test(args[0])) archive.push(parsed.positionals.shift() ?? "");
  const paths = [...archive, ...valuesOf(parsed, "-C", "--directory", "-T", "--files-from"), ...parsed.positionals];
  if (/t/.test(mode) || has(parsed, "--list")) return assess("read", "tar lists an archive", paths);
  if (/x/.test(mode) || has(parsed, "--extract", "--get")) return assess("unknown", "tar extracts to paths named inside the archive", paths);
  return assess("write", "tar creates an archive", paths);
}

function compressor(command: string, args: readonly string[]): CommandAssessment {
  const parsed = parseArgs(args, set("-S", "--suffix", "-o", "-T", "--threads"));
  if (command === "unzip") {
    return has(parsed, "-l", "-v", "-t", "-Z", "-p", "-c")
      ? assess("read", "unzip lists or prints an archive", parsed.positionals)
      : assess("unknown", "unzip extracts to paths named inside the archive", [...parsed.positionals, ...valuesOf(parsed, "-d")]);
  }
  if (command === "zip") return assess("write", "zip creates an archive", parsed.positionals);
  if (has(parsed, "-c", "--stdout", "-l", "--list", "-t", "--test")) return assess("read", `${command} prints or tests data`, parsed.positionals);
  return assess("write", `${command} replaces files with their (de)compressed form`, parsed.positionals);
}

export interface SymlinkOperands {
  target: string;
  
  targetIndex: number;
  link: string;
}








export function symlinkOperands(argv: readonly string[]): SymlinkOperands | null {
  if (argv[0] !== "ln") return null;
  let symbolic = false;
  let relative = false;
  let targetDirectory = false;
  const positionals: { text: string; index: number }[] = [];
  for (let index = 1; index < argv.length; index++) {
    const token = argv[index];
    if (token === "--") {
      for (let rest = index + 1; rest < argv.length; rest++)
        positionals.push({ text: argv[rest], index: rest });
      break;
    }
    if (token.startsWith("--")) {
      if (token === "--symbolic") symbolic = true;
      else if (token === "--relative") relative = true;
      else if (token === "--target-directory" || token.startsWith("--target-directory=")) targetDirectory = true;
      else if (token === "--suffix") index++;
      continue;
    }
    if (token.startsWith("-") && token.length > 1) {
      for (let flag = 1; flag < token.length; flag++) {
        if (token[flag] === "s") symbolic = true;
        else if (token[flag] === "r") relative = true;
        else if (token[flag] === "t") { targetDirectory = true; break; }
        else if (token[flag] === "S") { if (flag === token.length - 1) index++; break; }
      }
      continue;
    }
    positionals.push({ text: token, index });
  }
  if (!symbolic || relative || targetDirectory || positionals.length !== 2) return null;
  const [target, link] = positionals;
  return { target: target.text, targetIndex: target.index, link: link.text };
}

function fileMutation(command: string, args: readonly string[]): CommandAssessment {
  const valued: Record<string, ReadonlySet<string>> = {
    mkdir: set("-m", "--mode"), touch: set("-t", "-d", "-r", "--date", "--reference"),
    cp: set("-t", "--target-directory", "-S", "--suffix"), mv: set("-t", "--target-directory", "-S", "--suffix"),
    ln: set("-t", "--target-directory", "-S", "--suffix"), install: set("-m", "-o", "-g", "-t", "--mode", "--owner", "--group", "--target-directory"),
    tee: set(), chmod: set("--reference"), rmdir: set(), mktemp: set("-p", "--tmpdir", "--suffix"),
  };
  const parsed = parseArgs(args, valued[command] ?? set());
  const paths = [...parsed.positionals, ...valuesOf(parsed, "-t", "--target-directory", "-r", "--reference")];
  if (command === "chmod") {
    
    if (!has(parsed, "--reference")) paths.shift();
    return assess("write", "chmod changes file modes", paths);
  }
  if (command === "install" && has(parsed, "-o", "-g", "--owner", "--group"))
    return assess("privileged", "install changes file ownership", paths);
  if (command === "mktemp") return assess("write", "mktemp creates an empty temporary file", valuesOf(parsed, "-p", "--tmpdir"));
  return assess("write", `${command} changes files`, paths);
}







export function assessArgv(argv: readonly string[]): CommandAssessment {
  const [program = "", ...args] = argv;
  if (!program) return assess("read", "empty command");
  if (program.includes("\u0001")) return assess("unknown", "the program name is computed at runtime");
  if (program.includes("/")) {
    const base = program.slice(program.lastIndexOf("/") + 1);
    if (/^\/(?:usr\/(?:local\/)?)?s?bin\/[^/]+$|^\/opt\/homebrew\/bin\/[^/]+$/.test(program)) return assessArgv([base, ...args]);
    return assess("execute", `${program} runs a program from a path`, [program]);
  }
  const command = program;

  if (args.length === 1 && TOOLCHAINS.has(command) &&
      (VERSION_FLAGS.has(args[0]) || (args[0] === "-v" && SHORT_VERSION_TOOLS.has(command))))
    return assess("read", `${command} ${args[0]} prints version or usage`);

  if (/^[A-Za-z_]\w*=/.test(command)) return assessAssignment(command) ?? assess("read", "shell variable assignment");
  if (PRIVILEGED_PROGRAMS.has(command)) return assess("privileged", `${command} changes system or security settings`);
  if (NETWORK_PROGRAMS.has(command)) return assess("network", `${command} contacts other machines`);
  if (DESTRUCTIVE_PROGRAMS.has(command)) return assess("destructive", `${command} deletes data or stops processes`, parseArgs(args).positionals);

  switch (command) {
    case "git": return git(args);
    case "rg": case "grep": case "egrep": case "fgrep": case "ag": case "ack": return grepLike(command, args);
    case "sed": case "gsed": return sed(args);
    case "awk": case "gawk": case "mawk": case "nawk": return awk(command, args);
    case "find": case "gfind": return find(args);
    case "xargs": return xargs(args);
    case "env": case "timeout": case "nice": case "stdbuf": case "time": case "command":
    case "builtin": case "exec": case "nohup": case "caffeinate":
      return wrapper(command, args);
    case "npm": case "pnpm": case "yarn": case "bun": case "pip": case "pip3": case "uv": case "brew":
    case "gem": case "bundle": case "poetry": case "pipenv": case "conda": case "composer":
      return packageManager(command, args);
    case "npx": case "pnpx": case "bunx": return npxLike(command, args);
    case "python": case "python3": return interpreter(command, args);
    case "docker": case "podman": case "nerdctl": return container(command, args);
    case "tar": case "gtar": case "bsdtar": return tar(args);
    case "zip": case "unzip": case "gzip": case "gunzip": case "bzip2": case "bunzip2": case "xz": case "unxz": case "zstd":
      return compressor(command, args);
    case "mkdir": case "touch": case "cp": case "mv": case "ln": case "install": case "tee": case "chmod": case "rmdir": case "mktemp":
      return fileMutation(command, args);
    case "cd": case "pushd": {
      const target = parseArgs(args, set()).positionals[0];
      return { ...assess("read", `${command} changes directory`, target && target !== "-" ? [target] : []), chdir: target && target !== "-" ? target : null };
    }
    case "popd": return { ...assess("read", "popd changes directory"), chdir: null };
    case "eval": return { ...assess("read", "eval runs a command string"), script: args.join(" ") };
    case "source": case ".": return assess("execute", `${command} runs a shell file in the current shell`, args.slice(0, 1));
    case "export": case "declare": case "typeset": case "local": case "readonly": {
      const assignments = args.filter((arg) => arg.includes("="));
      if (!args.filter((arg) => !arg.startsWith("-")).length) return assess("sensitive", `${command} prints the environment`);
      const worst = assignments.map(assessAssignment).find(Boolean);
      return worst ?? assess("read", `${command} sets shell variables`);
    }
    case "set": return args.length ? assess("read", "set changes shell options") : assess("sensitive", "set prints every shell variable");
    case "printenv": return args.length && !args.some((name) => SECRET_NAME.test(name))
      ? assess("read", "printenv prints named variables")
      : assess("sensitive", "printenv may print secrets");
    case "alias": return args.some((arg) => arg.includes("=")) ? assess("execute", "alias redefines later commands") : assess("read", "alias lists aliases");
    case "trap": return args.length > 1 ? assess("execute", "trap installs a command to run later") : assess("read", "trap lists traps");
    case "sort": {
      const parsed = parseArgs(args, set("-o", "--output", "-k", "--key", "-t", "--field-separator", "-T", "--temporary-directory", "-S", "--buffer-size", "--parallel", "--files0-from"));
      const output = valuesOf(parsed, "-o", "--output");
      return assess(output.length ? "write" : "read", output.length ? "sort -o writes a file" : "sort orders lines", [...parsed.positionals, ...output, ...valuesOf(parsed, "--files0-from")]);
    }
    case "uniq": {
      const parsed = parseArgs(args, set("-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"));
      return assess(parsed.positionals.length > 1 ? "write" : "read", parsed.positionals.length > 1 ? "uniq writes its output file" : "uniq filters lines", parsed.positionals);
    }
    case "xxd": {
      const parsed = parseArgs(args, set("-c", "-g", "-l", "-s", "-o", "-n"));
      return assess(parsed.positionals.length > 1 ? "write" : "read", parsed.positionals.length > 1 ? "xxd writes its output file" : "xxd dumps bytes", parsed.positionals);
    }
    case "base64": {
      const parsed = parseArgs(args, set("-i", "-o", "--input", "--output", "-b", "-w", "--wrap"));
      const output = valuesOf(parsed, "-o", "--output");
      return assess(output.length ? "write" : "read", "base64 encodes data", [...parsed.positionals, ...valuesOf(parsed, "-i", "--input"), ...output]);
    }
    case "jq": case "yq": case "gojq": {
      const parsed = parseArgs(args, set("--arg", "--argjson", "--slurpfile", "--rawfile", "-f", "--from-file", "--indent", "-L", "--args", "--jsonargs"));
      const files = [...valuesOf(parsed, "-f", "--from-file")];
      const operands = [...parsed.positionals];
      if (!files.length) operands.shift();
      const pairs = parsed.flags.filter((flag) => ["--arg", "--argjson", "--slurpfile", "--rawfile"].includes(flag)).length;
      operands.splice(0, pairs);
      return assess("read", `${command} processes JSON`, [...files, ...operands]);
    }
    case "date":
      return args.some((arg) => arg === "-s" || arg === "--set" || /^\d{4,}/.test(arg))
        ? assess("privileged", "date sets the system clock") : assess("read", "date prints the time");
    case "hostname":
      return parseArgs(args).positionals.length ? assess("privileged", "hostname renames the machine") : assess("read", "hostname prints the host name");
    case "crontab": return args.includes("-l") ? assess("read", "crontab -l lists jobs") : assess("privileged", "crontab installs scheduled jobs");
    case "defaults": return ["read", "domains", "read-type", "find"].includes(args[0]) ? assess("read", "defaults reads preferences") : assess("privileged", "defaults changes system preferences");
    case "security": return assess("sensitive", "security accesses the keychain");
    case "sysctl": return args.some((arg) => arg === "-w" || arg.includes("=")) ? assess("privileged", "sysctl changes kernel settings") : assess("read", "sysctl reads kernel settings");
    case "xattr": return args.some((arg) => /^-[a-z]*[dcw]/.test(arg)) ? assess("privileged", "xattr changes extended attributes (including quarantine)") : assess("read", "xattr reads extended attributes", parseArgs(args).positionals);
    case "open": case "xdg-open": case "start": return assess("unknown", `${command} opens an application, file or URL`);
    case "code": case "cursor": case "subl": case "idea": case "vim": case "nvim": case "nano": case "emacs": case "vi":
      return assess("unknown", `${command} opens an editor`);
    case "patch": return assess("unknown", "patch writes the paths named inside the patch", parseArgs(args, set("-p", "-d", "-i", "-o")).positionals);
    case "rsync": return assess("network", "rsync copies to or from other machines");
    case "yes": return assess("unknown", "yes produces endless output");
  }
  if (SHELLS.has(command)) return shell(command, args);
  if (EXECUTE_PROGRAMS.has(command)) return assess("execute", `${command} runs project code or a build/test tool`);
  if (READ_FILE_PROGRAMS[command]) return assess("read", `${command} reads files`, parseArgs(args, READ_FILE_PROGRAMS[command]).positionals);
  if (NO_PATH_PROGRAMS.has(command)) return assess("read", `${command} prints information`);
  return assess("unknown", `${command} is not a recognized program`);
}
