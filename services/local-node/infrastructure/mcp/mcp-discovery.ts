import type { McpDiscoveryResponse, McpDiscoverySource, DiscoveredMcpServer } from "../../../../packages/contracts/runtime-config.js";
export type { McpDiscoverySource, DiscoveredMcpServer } from "../../../../packages/contracts/runtime-config.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { parse as parseJsonc, type ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import type { McpServerConfig } from "../runtime/config/config-types.js";
import { maskSecret } from "../runtime/config/config-secret.js";
import { isBuiltinMcpServerId } from "../runtime/config/builtin-mcp-servers.js";



const MAX_CONFIG_BYTES = 16 * 1024 * 1024;

type DiscoveryScope = "project" | "user";
type ConfigFormat =
  | "standard"
  | "vscode"
  | "opencode"
  | "codex"
  | "claude-user";

interface ConfigLocation {
  client: string;
  filePath: string;
  format: ConfigFormat;
  scope: DiscoveryScope;
  workspaceDirectory?: string;
}

interface EntryGroup {
  entries: Record<string, unknown>;
  scope: DiscoveryScope;
}

export type McpDiscoveryWarning = McpDiscoveryResponse["warnings"][number];

export interface McpDiscoveryResult extends McpDiscoveryResponse {
  locations: Array<McpDiscoverySource & {
    kind: "mcp";
    status: "found" | "missing" | "error";
    count: number;
    message?: string;
  }>;
  unsupported: Array<McpDiscoverySource & { name: string; reason: string }>;
}

export interface McpDiscoveryOptions {
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  extraDirectories?: string[];
}










export function maskMcpServerSecrets(server: McpServerConfig): McpServerConfig {
  if (server.builtin || isBuiltinMcpServerId(server.id)) {
    const { env: _env, headers: _headers, ...rest } = server;
    return rest;
  }
  const maskMap = (values: Record<string, string> | undefined) =>
    values
      ? Object.fromEntries(
          Object.entries(values).map(([key, value]) => [
            key,
            maskSecret(value) ?? "****",
          ]),
        )
      : undefined;
  const env = maskMap(server.env);
  const headers = maskMap(server.headers);
  return {
    ...server,
    ...(env ? { env } : {}),
    ...(headers ? { headers } : {}),
  };
}


export function maskMcpDiscoverySecrets(
  result: McpDiscoveryResult,
): McpDiscoveryResult {
  return {
    ...result,
    servers: result.servers.map((entry) => ({
      ...entry,
      server: maskMcpServerSecrets(entry.server),
    })),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function primitiveStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string | number | boolean =>
      ["string", "number", "boolean"].includes(typeof item),
    )
    .map(String);
}

function stringMap(value: unknown): Record<string, string> | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const entries = Object.entries(record)
    .filter((entry): entry is [string, string | number | boolean] =>
      ["string", "number", "boolean"].includes(typeof entry[1]),
    )
    .map(([key, item]) => [key, String(item)] as const);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function normalizeWorkingDirectory(
  value: unknown,
  projectDirectory: string | undefined,
  homeDir: string,
): string | undefined {
  const fallback = projectDirectory
    ? path.resolve(projectDirectory)
    : undefined;
  if (typeof value !== "string" || !value.trim()) return fallback;

  let cwd = value.trim();
  if (fallback)
    cwd = cwd.replace(/\$\{(?:workspaceFolder|workspaceRoot)\}/g, fallback);
  cwd = cwd.replace(/\$\{userHome\}/g, homeDir);
  if (cwd === "~") cwd = homeDir;
  else if (cwd.startsWith(`~${path.sep}`))
    cwd = path.join(homeDir, cwd.slice(2));
  if (!path.isAbsolute(cwd) && !cwd.includes("${") && fallback)
    cwd = path.resolve(fallback, cwd);
  return cwd;
}

function normalizeServer(
  name: string,
  value: unknown,
  projectDirectory: string | undefined,
  homeDir: string,
  hasProjectBase: boolean,
): Omit<McpServerConfig, "id"> | null {
  const record = asRecord(value);
  if (!record) return null;

  const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
  if (type === 'sse') return null;
  if (typeof record.url === 'string') {
    const url = new URL(record.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return { name: name.trim() || url.hostname, command: '', transport: 'http', url: url.toString(), headers: stringMap(record.headers ?? record.http_headers), enabled: record.enabled !== false && record.disabled !== true };
  }

  let command = "";
  let args: string[] = [];
  if (typeof record.command === "string") {
    command = record.command.trim();
    args = primitiveStrings(record.args);
  } else if (Array.isArray(record.command)) {
    const commandParts = primitiveStrings(record.command);
    command = commandParts[0]?.trim() ?? "";
    args = commandParts.slice(1);
  } else {
    const commandRecord = asRecord(record.command);
    if (commandRecord && typeof commandRecord.path === "string") {
      command = commandRecord.path.trim();
      args = primitiveStrings(commandRecord.args);
    }
  }

  if (!command || command.includes("\0")) return null;
  const env = stringMap(record.env ?? record.environment);
  const cwd = normalizeWorkingDirectory(record.cwd, projectDirectory, homeDir);
  if (
    !path.isAbsolute(command) &&
    /[\\/]/.test(command) &&
    !command.includes("${")
  ) {
    if (!record.cwd && !hasProjectBase)
      throw new Error(`Cannot resolve relative MCP executable '${command}' from a user-level configuration without an explicit cwd.`);
    const absolute =
      cwd && path.isAbsolute(cwd) ? path.resolve(cwd, command) : undefined;
    let exists = false;
    try {
      exists = !!absolute && fs.statSync(absolute).isFile();
    } catch {
    }
    if (!exists)
      throw new Error(
        `Cannot resolve relative MCP executable '${command}' from cwd '${cwd ?? "(unset)"}'. Configure an absolute command or the original executable's cwd.`,
      );
    command = absolute!;
  }
  return {
    name: name.trim() || command,
    command,
    ...(args.length > 0 ? { args } : {}),
    ...(env ? { env } : {}),
    ...(cwd ? { cwd } : {}),
    enabled: record.enabled !== false && record.disabled !== true,
  };
}

function serverFingerprint(
  server: Omit<McpServerConfig, "id" | "name" | "enabled">,
): string {
  const sortedEnv = server.env
    ? Object.fromEntries(
        Object.entries(server.env).sort(([a], [b]) => a.localeCompare(b)),
      )
    : undefined;
  return createHash("sha256")
    .update(
      JSON.stringify({
        ...(server.transport === "http" ? { transport: "http", url: server.url, headers: Object.fromEntries(Object.entries(server.headers ?? {}).sort()) } : {}),
        command: server.command,
        args: server.args ?? [],
        env: sortedEnv ?? {},
        cwd: server.cwd ?? "",
      }),
    )
    .digest("hex")
    .slice(0, 16);
}

function discoveredId(name: string, fingerprint: string): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 32) || "server";
  return `discovered-${slug}-${fingerprint.slice(0, 10)}`;
}

function parseConfig(location: ConfigLocation, text: string): unknown {
  if (location.format === "codex") return parseToml(text);
  const errors: ParseError[] = [];
  const parsed = parseJsonc(text, errors, {
    allowTrailingComma: true,
  }) as unknown;
  if (errors.length > 0) {
    const first = errors[0];
    throw new Error(`Invalid JSON near offset ${first.offset}`);
  }
  return parsed;
}

function entryGroups(
  location: ConfigLocation,
  parsed: unknown,
  projectDirectory?: string,
): EntryGroup[] {
  const root = asRecord(parsed);
  if (!root) return [];

  if (location.format === "standard") {
    const entries = asRecord(root.mcpServers);
    return entries ? [{ entries, scope: location.scope }] : [];
  }
  if (location.format === "vscode") {
    const entries = asRecord(root.servers);
    return entries ? [{ entries, scope: location.scope }] : [];
  }
  if (location.format === "opencode") {
    const entries = asRecord(root.mcp);
    return entries ? [{ entries, scope: location.scope }] : [];
  }
  if (location.format === "codex") {
    const entries = asRecord(root.mcp_servers);
    return entries ? [{ entries, scope: location.scope }] : [];
  }

  const groups: EntryGroup[] = [];
  const userEntries = asRecord(root.mcpServers);
  if (userEntries) groups.push({ entries: userEntries, scope: "user" });
  if (!projectDirectory) return groups;

  const projects = asRecord(root.projects);
  if (!projects) return groups;
  const target = path.resolve(projectDirectory);
  for (const [projectPath, projectValue] of Object.entries(projects)) {
    if (path.resolve(projectPath) !== target) continue;
    const projectEntries = asRecord(asRecord(projectValue)?.mcpServers);
    if (projectEntries)
      groups.push({ entries: projectEntries, scope: "project" });
  }
  return groups;
}

function displayPath(
  filePath: string,
  homeDir: string,
  projectDirectory?: string,
): string {
  const resolved = path.resolve(filePath);
  if (projectDirectory) {
    const project = path.resolve(projectDirectory);
    const relative = path.relative(project, resolved);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
      return `./${relative}`;
  }
  const relativeHome = path.relative(path.resolve(homeDir), resolved);
  if (
    relativeHome &&
    !relativeHome.startsWith("..") &&
    !path.isAbsolute(relativeHome)
  )
    return `~/${relativeHome}`;
  return resolved;
}

function editorUserDirectory(
  appName: string,
  homeDir: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string {
  if (platform === "darwin")
    return path.join(
      homeDir,
      "Library",
      "Application Support",
      appName,
      "User",
    );
  if (platform === "win32")
    return path.join(
      env.APPDATA || path.join(homeDir, "AppData", "Roaming"),
      appName,
      "User",
    );
  return path.join(
    env.XDG_CONFIG_HOME || path.join(homeDir, ".config"),
    appName,
    "User",
  );
}

const projectConfigs: ReadonlyArray<readonly [client: string, file: string, format: ConfigFormat]> = [
  ["Claude Code", ".mcp.json", "standard"],
  ["Cursor", ".cursor/mcp.json", "standard"],
  ["VS Code", ".vscode/mcp.json", "vscode"],
  ["Windsurf", ".windsurf/mcp_config.json", "standard"],
  ["Roo Code", ".roo/mcp.json", "standard"],
  ["Kilo Code", ".kilocode/mcp.json", "standard"],
  ["OpenCode", "opencode.json", "opencode"],
  ["OpenCode", "opencode.jsonc", "opencode"],
  ["OpenCode", ".opencode/opencode.json", "opencode"],
  ["OpenCode", ".opencode/opencode.jsonc", "opencode"],
  ["Codex", ".codex/config.toml", "codex"],
  ["Gemini CLI", ".gemini/settings.json", "standard"],
];

function configLocations(
  projectDirectory: string | undefined,
  options: McpDiscoveryOptions,
): ConfigLocation[] {
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, ".config");
  const locations: ConfigLocation[] = [];
  if (projectDirectory) {
    for (const [client, file, format] of projectConfigs) {
      locations.push({
        client, filePath: path.join(projectDirectory, file), format,
        scope: "project", workspaceDirectory: projectDirectory,
      });
    }
  }

  function user(client: string, directory: string, file: string, format: ConfigFormat = "standard") {
    locations.push({client, filePath: path.join(directory, file), format, scope: "user"});
  }

  user("Claude Code", homeDir, ".claude.json", "claude-user");
  if (env.CLAUDE_CONFIG_DIR)
    user("Claude Code", env.CLAUDE_CONFIG_DIR, ".claude.json", "claude-user");
  user("Claude Code", env.CLAUDE_CONFIG_DIR || path.join(homeDir, ".claude"), "settings.json");
  const desktopConfig = "Claude/claude_desktop_config.json";
  if (platform === "darwin") {
    user("Claude Desktop", path.join(homeDir, "Library/Application Support"), desktopConfig);
  } else if (platform === "win32") {
    user("Claude Desktop", env.APPDATA || path.join(homeDir, "AppData/Roaming"), desktopConfig);
  } else {
    user("Claude Desktop", xdgConfig, desktopConfig);
    user("Claude Desktop", xdgConfig, "claude/claude_desktop_config.json");
  }
  user("Cursor", homeDir, ".cursor/mcp.json");
  user("Windsurf", homeDir, ".codeium/windsurf/mcp_config.json");
  user("OpenCode", xdgConfig, "opencode/opencode.json", "opencode");
  user("OpenCode", xdgConfig, "opencode/opencode.jsonc", "opencode");
  user("Codex", env.CODEX_HOME || path.join(homeDir, ".codex"), "config.toml", "codex");
  user("Gemini CLI", homeDir, ".gemini/settings.json");

  const editorApps = [
    ["VS Code", "Code"],
    ["VS Code Insiders", "Code - Insiders"],
    ["VSCodium", "VSCodium"],
    ["Cursor", "Cursor"],
  ] as const;
  for (const [client, appName] of editorApps) {
    const userDir = editorUserDirectory(appName, homeDir, platform, env);
    user(client, userDir, "mcp.json", "vscode");
    const storage = path.join(userDir, "globalStorage");
    user("Cline", storage, "saoudrizwan.claude-dev/settings/cline_mcp_settings.json");
    user("Roo Code", storage, "rooveterinaryinc.roo-cline/settings/mcp_settings.json");
    user("Kilo Code", storage, "kilocode.kilo-code/settings/mcp_settings.json");
  }

  for (const directory of options.extraDirectories ?? []) {
    for (const location of configLocations(directory, {
      ...options,
      extraDirectories: [],
    })) {
      if (location.scope === "project") locations.push(location);
    }
    locations.push({
      client: "Custom",
      filePath: path.join(directory, "mcp.json"),
      format: "standard",
      scope: "user",
      workspaceDirectory: directory,
    });
    locations.push({
      client: "Codex",
      filePath: path.join(directory, "config.toml"),
      format: "codex",
      scope: "user",
      workspaceDirectory: directory,
    });
  }

  const unique = new Map<string, ConfigLocation>();
  for (const location of locations)
    unique.set(
      `${location.format}\0${path.resolve(location.filePath)}`,
      location,
    );
  return [...unique.values()];
}

export function discoverLocalMcpServers(
  projectDirectory?: string,
  options: McpDiscoveryOptions = {},
): McpDiscoveryResult {
  const homeDir = options.homeDir ?? os.homedir();
  const discovered = new Map<string, DiscoveredMcpServer>();
  const warnings: McpDiscoveryWarning[] = [];
  let scannedFiles = 0;
  const locations: McpDiscoveryResult["locations"] = [];
  const unsupported: McpDiscoveryResult["unsupported"] = [];

  for (const location of configLocations(projectDirectory, options)) {
    const sourcePath = displayPath(
      location.filePath,
      homeDir,
      projectDirectory,
    );
    const report: McpDiscoveryResult["locations"][number] = {
      client: location.client,
      path: sourcePath,
      scope: location.scope,
      kind: "mcp",
      status: "missing",
      count: 0,
    };
    locations.push(report);
    if (!fs.existsSync(location.filePath)) continue;
    try {
      const stat = fs.statSync(location.filePath);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_CONFIG_BYTES)
        throw new Error("Configuration file is larger than 1 MB");
      report.status = "found";
      scannedFiles += 1;
      const parsed = parseConfig(
        location,
        fs.readFileSync(location.filePath, "utf8"),
      );
      for (const group of entryGroups(location, parsed, projectDirectory)) {
        for (const [name, value] of Object.entries(group.entries)) {
          let normalized: ReturnType<typeof normalizeServer>;
          try {
            normalized = normalizeServer(
              name,
              value,
              location.workspaceDirectory ?? projectDirectory,
              homeDir,
              group.scope === "project" || Boolean(location.workspaceDirectory),
            );
          } catch (error) {
            unsupported.push({
              client: location.client,
              path: sourcePath,
              scope: group.scope,
              name,
              reason: error instanceof Error ? error.message : String(error),
            });
            continue;
          }
          if (!normalized) {
            unsupported.push({
              client: location.client,
              path: sourcePath,
              scope: group.scope,
              name,
              reason: asRecord(value)?.url
                ? "Use a Streamable HTTP MCP endpoint; legacy SSE or an invalid URL is not supported"
                : "Missing or unsupported launch command",
            });
            continue;
          }
          report.count++;
          const fingerprint = serverFingerprint(normalized);
          const source = {
            client: location.client,
            path: sourcePath,
            scope: group.scope,
          };
          const existing = discovered.get(fingerprint);
          if (existing) {
            if (
              !existing.sources.some(
                (item) =>
                  item.client === source.client &&
                  item.path === source.path &&
                  item.scope === source.scope,
              )
            ) {
              existing.sources.push(source);
            }
            continue;
          }
          discovered.set(fingerprint, {
            fingerprint,
            server: {
              id: discoveredId(normalized.name, fingerprint),
              ...normalized,
            },
            sources: [source],
          });
        }
      }
    } catch (error) {
      report.status = "error";
      report.message = error instanceof Error ? error.message : String(error);
      warnings.push({
        client: location.client,
        path: sourcePath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    servers: [...discovered.values()].sort((a, b) =>
      a.server.name.localeCompare(b.server.name),
    ),
    scannedFiles,
    warnings,
    locations,
    unsupported,
  };
}
