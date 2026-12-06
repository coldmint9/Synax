















import fs from "node:fs/promises";
import path from "node:path";
import { writeJsonFileAtomic } from "../../persistence/atomic-json-file.js";
import {
  createDefaultGlobalConfig,
  createDefaultUserGlobalConfig,
} from "../config/config-defaults.js";
import { logger } from "../logger.js";

export const CONFIG_DIR = "config";

export const GLOBAL_CONFIG_FILE = `${CONFIG_DIR}/global-config.json`;

export const TEMPLATE_CONFIG_FILE = `${CONFIG_DIR}/template-config.json`;

export const MEMORY_CONFIG_FILE = `${CONFIG_DIR}/memory.json`;







export function isCarriedConfig(relative: string): boolean {
  return (
    relative === GLOBAL_CONFIG_FILE ||
    relative === TEMPLATE_CONFIG_FILE ||
    relative === MEMORY_CONFIG_FILE
  );
}

export interface ConfigCarry {
  
  carried: string[];
  
  warnings: string[];
  
  repairs: string[];
}

type ConfigRead =
  | { state: "missing" }
  | { state: "invalid"; error: string }
  | { state: "ok"; value: Record<string, unknown> };

async function readConfig(file: string): Promise<ConfigRead> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" };
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return { state: "invalid", error: "not a JSON object" };
    return { state: "ok", value: parsed };
  } catch (error) {
    return {
      state: "invalid",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}


const ENTRY_KEYS = ["id", "host"] as const;

function entryKey(value: unknown): string | null {
  if (!isPlainObject(value)) return null;
  for (const key of ENTRY_KEYS) {
    const id = value[key];
    if (typeof id === "string" && id) return `${key}:${id}`;
  }
  return null;
}

function isKeyedArray(value: unknown): value is Array<Record<string, unknown>> {
  return Array.isArray(value) && value.length > 0 && value.every((item) => entryKey(item) !== null);
}


function stayedAtDefault(existing: unknown, fallback: unknown): boolean {
  if (existing === "" || existing === null || existing === undefined) return true;
  if (fallback === undefined) return false;
  return JSON.stringify(existing) === JSON.stringify(fallback);
}

function mergeArrays(incoming: unknown[], existing: unknown[]): unknown[] {
  
  if (!isKeyedArray(incoming) || !isKeyedArray(existing)) {
    return existing.length > 0 ? existing : incoming;
  }
  const merged: unknown[] = [...existing];
  const positions = new Map(merged.map((item, index) => [entryKey(item)!, index]));
  for (const item of incoming) {
    const key = entryKey(item)!;
    const position = positions.get(key);
    if (position === undefined) {
      positions.set(key, merged.length);
      merged.push(item);
    } else {
      
      merged[position] = mergeConfigValue(item, merged[position], undefined);
    }
  }
  return merged;
}





export function mergeConfigValue(
  incoming: unknown,
  existing: unknown,
  fallback: unknown,
): unknown {
  if (existing === undefined) return incoming;
  if (incoming === undefined) return existing;
  if (Array.isArray(existing)) {
    return mergeArrays(Array.isArray(incoming) ? incoming : [], existing);
  }
  if (isPlainObject(existing)) {
    if (!isPlainObject(incoming)) return existing;
    const fallbackObject = isPlainObject(fallback) ? fallback : {};
    const merged: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(incoming), ...Object.keys(existing)])) {
      merged[key] = mergeConfigValue(incoming[key], existing[key], fallbackObject[key]);
    }
    return merged;
  }
  return stayedAtDefault(existing, fallback) ? incoming : existing;
}


export function mergeConfigFile(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown>,
  defaults: unknown,
): Record<string, unknown> {
  return mergeConfigValue(incoming, existing, defaults) as Record<string, unknown>;
}











export function repairProviderConfig(
  config: Record<string, unknown>,
): { config: Record<string, unknown>; repairs: string[] } {
  const repairs: string[] = [];
  const rawProviders = Array.isArray(config.providers)
    ? config.providers.filter(isPlainObject)
    : [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const provider of rawProviders) {
    const id = typeof provider.id === "string" ? provider.id.trim() : "";
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, provider);
  }
  if (byId.size !== rawProviders.length) {
    repairs.push(
      `providers: dropped ${rawProviders.length - byId.size} duplicate or nameless entries`,
    );
  }
  const providers = [...byId.values()];
  if (providers.length !== rawProviders.length) config.providers = providers;

  const connections = isPlainObject(config.providerConnections)
    ? config.providerConnections
    : {};

  for (const [id, provider] of byId) {
    const models = Array.isArray(provider.models)
      ? provider.models.filter(isPlainObject)
      : [];
    const connection = connections[id];
    const extra = isPlainObject(connection) && isPlainObject(connection.extra)
      ? connection.extra
      : null;
    const connectionModel =
      extra && typeof extra.model === "string" ? extra.model.trim() : "";

    if (models.length === 0) {
      if (connectionModel) {
        provider.models = [
          { id: connectionModel, label: connectionModel, capabilities: ["chat"] },
        ];
        repairs.push(`${id}: model list rebuilt from the connection (${connectionModel})`);
      } else if (provider.kind === "api") {
        
        
        provider.status = "inactive";
        repairs.push(`${id}: no model list and no connection model; marked inactive`);
      }
      continue;
    }

    const known = new Set(
      models
        .map((model) => (typeof model.id === "string" ? model.id : ""))
        .filter(Boolean),
    );
    if (connectionModel && !known.has(connectionModel) && extra) {
      const fallback =
        models.find((model) => model.isDefault === true) ?? models[0];
      const fallbackId = typeof fallback.id === "string" ? fallback.id : "";
      if (fallbackId) {
        extra.model = fallbackId;
        repairs.push(
          `${id}: connection model ${connectionModel} is gone; using ${fallbackId}`,
        );
      }
    }
  }

  const hasConnection = (id: string): boolean => {
    const connection = connections[id];
    return (
      isPlainObject(connection) &&
      Boolean(connection.apiKey || connection.apiKeyMasked)
    );
  };
  
  const apiProviders = providers.filter(
    (provider) =>
      (provider.kind === "api" || provider.kind === undefined) &&
      provider.status !== "inactive",
  );
  const repairDefault = (key: string): void => {
    const current = typeof config[key] === "string" ? config[key] : "";
    if (!current || apiProviders.some((provider) => provider.id === current)) return;
    const next =
      apiProviders.find((provider) => hasConnection(provider.id as string)) ??
      apiProviders[0];
    if (next) {
      config[key] = next.id;
      repairs.push(`${key}: ${current} -> ${String(next.id)}`);
    } else {
      delete config[key];
      repairs.push(`${key}: ${current} removed (no api provider left)`);
    }
  };
  repairDefault("defaultApiProviderId");
  repairDefault("defaultProviderId");

  return { config, repairs };
}








export async function carryConfigState(
  roots: { from: string; to: string },
  options: { replaceExisting?: boolean } = {},
): Promise<ConfigCarry> {
  const carry: ConfigCarry = { carried: [], warnings: [], repairs: [] };
  const replace = options.replaceExisting === true;

  const global = await readConfig(path.join(roots.from, GLOBAL_CONFIG_FILE));
  const template = await readConfig(path.join(roots.from, TEMPLATE_CONFIG_FILE));
  const memory = await readConfig(path.join(roots.from, MEMORY_CONFIG_FILE));
  for (const [file, read] of [
    [GLOBAL_CONFIG_FILE, global],
    [TEMPLATE_CONFIG_FILE, template],
    [MEMORY_CONFIG_FILE, memory],
  ] as const) {
    if (read.state === "invalid") {
      carry.warnings.push(`${file}: v2 file is unreadable (${read.error})`);
    }
  }
  
  const templateSource =
    template.state === "ok"
      ? template.value
      : global.state === "ok"
        ? global.value
        : null;

  await carryFile(
    roots,
    carry,
    GLOBAL_CONFIG_FILE,
    global.state === "ok" ? global.value : null,
    createDefaultUserGlobalConfig(),
    replace,
  );
  await carryFile(
    roots,
    carry,
    TEMPLATE_CONFIG_FILE,
    templateSource,
    createDefaultGlobalConfig(),
    replace,
  );
  
  await carryFile(
    roots,
    carry,
    MEMORY_CONFIG_FILE,
    memory.state === "ok" ? memory.value : null,
    undefined,
    replace,
    "copy-missing",
  );

  if (carry.carried.length > 0) {
    logger.info(
      {
        event: "storage.v2_migration_config",
        carried: carry.carried,
        repairs: carry.repairs,
        replaced: replace,
      },
      "v2 configuration carried into v3",
    );
  }
  return carry;
}

async function carryFile(
  roots: { from: string; to: string },
  carry: ConfigCarry,
  relative: string,
  incoming: Record<string, unknown> | null,
  defaults: unknown,
  replace: boolean,
  strategy: "merge" | "copy-missing" = "merge",
): Promise<void> {
  if (!incoming) return;
  const target = path.join(roots.to, relative);
  const existing = await readConfig(target);
  if (existing.state === "invalid") {
    
    carry.warnings.push(`${relative}: v3 file is unreadable (${existing.error})`);
    return;
  }
  if (existing.state === "ok" && strategy === "copy-missing") return;
  const merged =
    replace || existing.state === "missing"
      ? incoming
      : mergeConfigFile(incoming, existing.value, defaults);
  let next = merged;
  if (strategy === "merge") {
    const repaired = repairProviderConfig(merged);
    next = repaired.config;
    for (const repair of repaired.repairs) {
      carry.repairs.push(`${relative}: ${repair}`);
    }
  }
  try {
    writeJsonFileAtomic(target, next);
    carry.carried.push(relative);
  } catch (error) {
    carry.warnings.push(
      `${relative}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
