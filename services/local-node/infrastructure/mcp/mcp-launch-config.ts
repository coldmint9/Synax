import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServerConfig } from "../runtime/config/config-types.js";








const CHILD_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  "PATH", "HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP",
  "LANG", "LC_ALL", "LC_CTYPE", "SHELL", "TERM",
  "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "PROGRAMDATA",
  "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH",
  "USER", "USERNAME", "LOGNAME",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
  "http_proxy", "https_proxy", "no_proxy", "all_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
]);

function baseEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && CHILD_ENV_ALLOWLIST.has(entry[0]),
    ),
  );
}


export function mcpChildEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  return baseEnv(source);
}

function expandConfigValue(
  value: string,
  cwd: string,
  env: Record<string, string>,
): string {
  return value
    .replace(/\$\{(?:workspaceFolder|workspaceRoot)\}/g, cwd)
    .replace(/\$\{userHome\}/g, os.homedir())
    .replace(
      /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (match, name: string) => env[name] ?? match,
    )
    .replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (match, name: string) => env[name] ?? match,
    )
    .replace(
      /\$([A-Za-z_][A-Za-z0-9_]*)/g,
      (match, name: string) => env[name] ?? match,
    )
    .replace(
      /%([A-Za-z_][A-Za-z0-9_]*)%/g,
      (match, name: string) => env[name] ?? match,
    );
}


export function mcpLaunchConfig(config: McpServerConfig, workspaceDirectory?: string) {
  const inheritedEnv = baseEnv();
  const workspacePlaceholder = (value: string | undefined): boolean =>
    Boolean(value && /\$\{(?:workspaceFolder|workspaceRoot)\}/.test(value));
  const cwdNeedsWorkspace = workspacePlaceholder(config.cwd);
  const argsNeedWorkspace =
    (config.args ?? []).some(workspacePlaceholder) ||
    Object.values(config.env ?? {}).some(workspacePlaceholder);
  if (
    !workspaceDirectory &&
    (cwdNeedsWorkspace || (argsNeedWorkspace && !config.cwd))
  )
    throw new Error(
      "This MCP launch config uses ${workspaceFolder}, but the session has no registered workspace.",
    );
  
  
  const expansionEnv: Record<string, string> = Object.fromEntries(
    Object.entries({ ...process.env, ...(config.env ?? {}) }).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  const base = workspaceDirectory ?? os.homedir();
  const rawCwd = expandConfigValue(config.cwd ?? base, base, expansionEnv);
  const expandedCwd = rawCwd === "~" ? os.homedir()
    : rawCwd.startsWith("~/") ? path.join(os.homedir(), rawCwd.slice(2)) : rawCwd;
  let cwd: string;
  try {
    cwd = fs.realpathSync(path.resolve(base, expandedCwd));
    if (!fs.statSync(cwd).isDirectory()) throw new Error("Not a directory");
  } catch {
    throw new Error(`MCP working directory is unavailable: ${expandedCwd}`);
  }
  const workspace = workspaceDirectory ?? cwd;
  const configuredEnv = Object.fromEntries(
    Object.entries(config.env ?? {}).map(([name, value]) => [
      name, expandConfigValue(value, workspace, expansionEnv),
    ]),
  );
  const env = { ...inheritedEnv, ...configuredEnv };
  let command = expandConfigValue(config.command, workspace, expansionEnv);
  if (!path.isAbsolute(command) && /[\\/]/.test(command)) {
    if (!config.cwd && !workspaceDirectory)
      throw new Error("A relative MCP executable requires an explicit cwd or project workspace.");
    command = path.resolve(cwd, command);
    try {
      if (!fs.statSync(command).isFile()) throw new Error("Not a file");
      fs.accessSync(command, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
    } catch {
      throw new Error(`MCP executable is unavailable: ${command} (cwd: ${cwd}). Set an absolute command or correct cwd.`);
    }
  }
  return {
    command,
    args: (config.args ?? []).map(value => expandConfigValue(value, workspace, expansionEnv)),
    env,
    cwd,
  };
}
