








import type { ToolMutability } from "../../protocol.js";
import { isRecord } from "../shared/provider-utils.js";

import { toModelToolName } from "../../../local-node/modules/agent-runtime/loop-ai-tools.js";
import {
  DEFAULT_GATEWAY_TIMEOUT_MS,
  createGatewayProvider,
  type GatewayProvider,
  type GatewayProviderOptions,
  type GatewayToolDefinition,
} from "./gateway-provider.js";

export const GATEWAY_URL_ENV = "SYNAX_TOOL_HOST_GATEWAY_URL";
export const GATEWAY_TOKEN_ENV = "SYNAX_TOOL_HOST_GATEWAY_TOKEN";
export const GATEWAY_TOOLS_ENV = "SYNAX_TOOL_HOST_GATEWAY_TOOLS";
export const GATEWAY_TIMEOUT_MS_ENV = "SYNAX_TOOL_HOST_GATEWAY_TIMEOUT_MS";

const MUTABILITIES: ReadonlySet<string> = new Set<ToolMutability>([
  "read",
  "write",
  "task",
]);


type ParsedGatewayTool = GatewayToolDefinition & { modelName: string };

function definitionFromEntry(
  entry: unknown,
  index: number,
): ParsedGatewayTool {
  const label = `${GATEWAY_TOOLS_ENV}[${index}]`;
  if (typeof entry === "string") {
    const name = entry.trim();
    if (!name) throw new Error(`${label} must be a non-empty tool name`);
    return { name, modelName: toModelToolName(name, true) };
  }
  if (!isRecord(entry)) {
    throw new Error(`${label} must be a tool name or an object`);
  }
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  if (!name) throw new Error(`${label}.name must be a non-empty string`);
  
  const modelName = toModelToolName(name, true);
  if (entry.modelName !== undefined) {
    if (typeof entry.modelName !== "string" || !entry.modelName.trim()) {
      throw new Error(`${label}.modelName must be a non-empty string`);
    }
    if (entry.modelName.trim() !== modelName) {
      throw new Error(
        `${label}.modelName must be ${modelName}, the name the engine declares for ${name}`,
      );
    }
  }
  const definition: ParsedGatewayTool = { name, modelName };
  if (entry.description !== undefined) {
    if (typeof entry.description !== "string") {
      throw new Error(`${label}.description must be a string`);
    }
    definition.description = entry.description;
  }
  if (entry.inputSchema !== undefined) {
    if (!isRecord(entry.inputSchema)) {
      throw new Error(`${label}.inputSchema must be an object`);
    }
    definition.inputSchema = { ...entry.inputSchema };
  }
  if (entry.mutability !== undefined) {
    if (
      typeof entry.mutability !== "string" ||
      !MUTABILITIES.has(entry.mutability)
    ) {
      throw new Error(`${label}.mutability must be read, write or task`);
    }
    definition.mutability = entry.mutability as ToolMutability;
  }
  if (entry.category !== undefined) {
    if (typeof entry.category !== "string" || !entry.category.trim()) {
      throw new Error(`${label}.category must be a non-empty string`);
    }
    definition.category = entry.category.trim();
  }
  return definition;
}


export function parseGatewayTools(raw: string): GatewayToolDefinition[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `${GATEWAY_TOOLS_ENV} must be valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${GATEWAY_TOOLS_ENV} must be a JSON array`);
  }
  const seen = new Set<string>();
  return parsed.map((entry, index) => {
    const definition = definitionFromEntry(entry, index);
    for (const name of new Set([definition.name, definition.modelName])) {
      if (seen.has(name)) {
        throw new Error(`${GATEWAY_TOOLS_ENV} lists ${name} more than once`);
      }
      seen.add(name);
    }
    return definition;
  });
}








export function gatewayToolAllowlistFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] | undefined {
  const raw = env[GATEWAY_TOOLS_ENV]?.trim();
  if (!raw) return undefined;
  try {
    return parseGatewayTools(raw).map((tool) => tool.name);
  } catch {
    return [];
  }
}


export function gatewayCallbackUrlFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return env[GATEWAY_URL_ENV]?.trim() ?? "";
}

function timeoutMsFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = env[GATEWAY_TIMEOUT_MS_ENV]?.trim();
  if (!raw) return DEFAULT_GATEWAY_TIMEOUT_MS;
  const value = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${GATEWAY_TIMEOUT_MS_ENV} must be a positive integer`);
  }
  return value;
}


export function gatewayProviderOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GatewayProviderOptions | undefined {
  
  const token = env[GATEWAY_TOKEN_ENV]?.trim();
  if (env[GATEWAY_TOKEN_ENV] !== undefined) delete env[GATEWAY_TOKEN_ENV];
  const rawUrl = env[GATEWAY_URL_ENV]?.trim();
  const rawTools = env[GATEWAY_TOOLS_ENV]?.trim();
  if (!rawUrl && !rawTools) return undefined;
  if (!rawUrl) {
    throw new Error(
      `${GATEWAY_URL_ENV} is required when ${GATEWAY_TOOLS_ENV} is set`,
    );
  }
  if (!rawTools) {
    throw new Error(
      `${GATEWAY_TOOLS_ENV} is required when ${GATEWAY_URL_ENV} is set`,
    );
  }
  const tools = parseGatewayTools(rawTools);
  if (tools.length === 0) return undefined;
  if (!token) {
    throw new Error(
      `${GATEWAY_TOKEN_ENV} must be set to a non-empty bearer token`,
    );
  }
  return {
    baseUrl: rawUrl,
    token,
    tools,
    timeoutMs: timeoutMsFromEnv(env),
  };
}


export function createGatewayProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GatewayProvider | undefined {
  const options = gatewayProviderOptionsFromEnv(env);
  return options ? createGatewayProvider(options) : undefined;
}
