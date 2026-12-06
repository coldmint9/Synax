import type { GlobalComputerUseSettings } from './config-types.js';
import fs from "node:fs";
import path from "node:path";
import { DATA_ROOT } from "../env.js";
import { logger } from "../logger.js";
import {
  backupPathOf,
  isValidJsonFile,
  writeJsonFileAtomic,
  writeJsonFilesAtomic,
} from "../../persistence/atomic-json-file.js";
import {
  BUILTIN_PROVIDERS,
  createDefaultGlobalConfig,
  createDefaultUserGlobalConfig,
} from "./config-defaults.js";
import {
  mergeBuiltinMcpServers,
  persistBuiltinMcpState,
} from "./builtin-mcp-servers.js";
import { mergeMcpSecrets } from "../../mcp/mcp-secrets.js";
import { normalizeGitLabHost } from "../../../modules/remote-pr/gitlab-host.js";
import {
  mergeWebSearchConfig,
  normalizeWebSearchConfig,
  prepareWebSearchConfigForStorage,
} from "./web-search-config.js";
import { pruneSuperCodingConfig } from "./super-coding-config.js";
import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  maskSecret,
} from "./config-secret.js";
import type {
  EffectiveConfig,
  GitLabConfig,
  GitLabAccount,
  GlobalConfig,
  McpServerConfig,
  ProjectConfig,
  ProviderConnection,
  ProviderDef,
  ProviderModelDef,
  UpdateGlobalConfigRequest,
  UpdateProjectConfigRequest,
} from "./config-types.js";

const GLOBAL_CONFIG_FILE = "global-config.json";
const TEMPLATE_CONFIG_FILE = "template-config.json";
const PROJECT_CONFIG_DIR = "projects";
const MIGRATION_MARKER_FILE = ".json-source";
const CUSTOM_API_PROVIDER_PREFIX = "custom-api:";
const TEMPLATE_PROVIDER_IDS = new Set(
  BUILTIN_PROVIDERS.map((provider) => provider.id),
);

let configStoreReady = false;

type ConfigLayers = {
  template: GlobalConfig;
  global: GlobalConfig;
};

export function getGlobalConfigFilePath(): string {
  ensureConfigStoreReady();
  return globalConfigPath();
}

export function getGlobalConfig(): GlobalConfig {
  return getGlobalConfigInternal(false);
}

export function getGlobalConfigForRuntime(): GlobalConfig {
  return getGlobalConfigInternal(true);
}

export function getGitLabTokenForHost(host: string): string | undefined {
  const normalized = normalizeGitLabHost(host);
  if (!normalized) return undefined;
  return getGlobalConfigForRuntime().gitLab?.accounts.find(
    (account) => account.host === normalized,
  )?.token;
}

function getGlobalConfigInternal(includeSecrets: boolean): GlobalConfig {
  ensureConfigStoreReady();
  const layers = loadConfigLayers(includeSecrets);
  return mergeGlobalConfigLayers(
    layers.template,
    layers.global,
    includeSecrets,
  );
}

export function updateGlobalConfig(
  patch: UpdateGlobalConfigRequest,
  updatedBy: string,
): GlobalConfig {
  ensureConfigStoreReady();
  const now = new Date().toISOString();
  const layers = loadConfigLayers(true);
  const nextLayers = applyGlobalConfigPatch(layers, patch, updatedBy, now);

  
  writeJsonFilesAtomicLogged([
    {
      filePath: templateConfigPath(),
      data: prepareGlobalConfigForStorage(nextLayers.template),
    },
    {
      filePath: globalConfigPath(),
      data: prepareGlobalConfigForStorage(nextLayers.global),
    },
  ]);
  writeMigrationMarker();
  return mergeGlobalConfigLayers(nextLayers.template, nextLayers.global, false);
}

export function getProjectConfig(projectId: string): ProjectConfig | null {
  return getProjectConfigInternal(projectId, false);
}

export function getProjectConfigForRuntime(
  projectId: string,
): ProjectConfig | null {
  return getProjectConfigInternal(projectId, true);
}

function getProjectConfigInternal(
  projectId: string,
  includeSecrets: boolean,
): ProjectConfig | null {
  ensureConfigStoreReady();
  const filePath = projectConfigPath(projectId);
  const stored = readJsonFile<ProjectConfig>(filePath);
  if (!stored) return null;
  return normalizeProjectConfig(stored, includeSecrets);
}

export function upsertProjectConfig(
  projectId: string,
  patch: UpdateProjectConfigRequest,
  updatedBy: string,
): ProjectConfig {
  ensureConfigStoreReady();
  const existing = getProjectConfigInternal(projectId, true);
  const now = new Date().toISOString();
  const preparedPatch: UpdateProjectConfigRequest = { ...patch };

  if ("providerConnection" in patch) {
    preparedPatch.providerConnection = prepareProjectConnectionForStorage(
      patch.providerConnection,
      existing?.providerConnection,
    );
  }

  const merged: ProjectConfig = existing
    ? {
        ...existing,
        ...preparedPatch,
        version: existing.version + 1,
        updatedAt: now,
        updatedBy,
      }
    : {
        projectId,
        version: 1,
        providerId: preparedPatch.providerId,
        modelId: preparedPatch.modelId,
        providerConnection: preparedPatch.providerConnection,
        limits: preparedPatch.limits,
        custom: preparedPatch.custom,
        updatedAt: now,
        updatedBy,
      };

  const stored = prepareProjectConfigForStorage(merged);
  writeJsonAtomic(projectConfigPath(projectId), stored);
  return normalizeProjectConfig(stored, false);
}

export function deleteProjectConfig(projectId: string): boolean {
  ensureConfigStoreReady();
  const filePath = projectConfigPath(projectId);
  const backupPath = `${filePath}.bak`;
  let deleted = false;

  if (fs.existsSync(filePath)) {
    fs.rmSync(filePath, { force: true });
    deleted = true;
  }
  if (fs.existsSync(backupPath)) {
    fs.rmSync(backupPath, { force: true });
    deleted = true || deleted;
  }
  invalidateJsonReadCache(filePath);
  return deleted;
}











export interface MemorySettings {
  
  budgetTokens: number;
  
  profilesEnabled: boolean;
  
  correctionsEnabled: boolean;
  
  subjectId: string;
}

export const DEFAULT_MEMORY_BUDGET_TOKENS = 600;
export const DEFAULT_MEMORY_SUBJECT_ID = "local";

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
  budgetTokens: DEFAULT_MEMORY_BUDGET_TOKENS,
  profilesEnabled: false,
  correctionsEnabled: false,
  subjectId: DEFAULT_MEMORY_SUBJECT_ID,
};

const MEMORY_CONFIG_FILE = "memory.json";

export function getMemoryConfigFilePath(dataRoot?: string): string {
  return dataRoot
    ? path.join(dataRoot, "config", MEMORY_CONFIG_FILE)
    : path.join(configRoot(), MEMORY_CONFIG_FILE);
}

function normalizeMemorySettings(raw: unknown): MemorySettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_MEMORY_SETTINGS };
  const record = raw as Record<string, unknown>;
  const budget = record.budgetTokens;
  const subject = record.subjectId;
  return {
    budgetTokens:
      typeof budget === "number" && Number.isFinite(budget) && budget > 0
        ? Math.floor(budget)
        : DEFAULT_MEMORY_BUDGET_TOKENS,
    
    profilesEnabled:
      typeof record.profilesEnabled === "boolean"
        ? record.profilesEnabled
        : false,
    correctionsEnabled:
      typeof record.correctionsEnabled === "boolean"
        ? record.correctionsEnabled
        : false,
    subjectId:
      typeof subject === "string" && subject.trim()
        ? subject.trim()
        : DEFAULT_MEMORY_SUBJECT_ID,
  };
}


export function readMemorySettings(dataRoot?: string): MemorySettings {
  const filePath = getMemoryConfigFilePath(dataRoot);
  try {
    if (!fs.existsSync(filePath)) return { ...DEFAULT_MEMORY_SETTINGS };
    return normalizeMemorySettings(
      JSON.parse(fs.readFileSync(filePath, "utf8")),
    );
  } catch (error) {
    logger.warn(
      `memory settings at ${filePath} are unreadable; keeping the defaults: ${String(error)}`,
    );
    return { ...DEFAULT_MEMORY_SETTINGS };
  }
}


export function updateMemorySettings(
  patch: Partial<MemorySettings>,
  dataRoot?: string,
): MemorySettings {
  const next = normalizeMemorySettings({
    ...readMemorySettings(dataRoot),
    ...Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ),
  });
  writeJsonAtomic(getMemoryConfigFilePath(dataRoot), next);
  return next;
}

export function getEffectiveConfig(projectId: string): EffectiveConfig {
  return getEffectiveConfigInternal(projectId, true);
}

export function getEffectiveConfigForDisplay(
  projectId: string,
): EffectiveConfig {
  return getEffectiveConfigInternal(projectId, false);
}

function getEffectiveConfigInternal(
  projectId: string,
  includeSecrets: boolean,
): EffectiveConfig {
  const global = getGlobalConfigInternal(includeSecrets);
  const project = getProjectConfigInternal(projectId, includeSecrets);

  const providerId = project?.providerId || global.defaultProviderId;
  const provider = findProvider(global.providers, providerId);
  const modelId =
    project?.modelId ||
    provider?.models.find((model) => model.isDefault)?.id ||
    provider?.models[0]?.id ||
    `${providerId}-default`;
  const model = findModel(provider, modelId);
  const globalConnection = global.providerConnections[providerId] ?? {
    providerId,
  };
  const connection: ProviderConnection = project?.providerConnection
    ? {
        ...globalConnection,
        ...project.providerConnection,
        providerId,
        extra: {
          ...(globalConnection.extra ?? {}),
          ...(project.providerConnection.extra ?? {}),
        },
      }
    : globalConnection;

  return {
    providerId,
    modelId,
    provider: provider ?? createFallbackProvider(providerId),
    model: model ?? { id: modelId, label: modelId, isDefault: true },
    connection,
    limits: {
      ...global.limits,
      ...(project?.limits ?? {}),
    },
  };
}

export function listAvailableProviders(): ProviderDef[] {
  return getGlobalConfig().providers.filter(
    (provider) => provider.status !== "inactive",
  );
}

export function getProviderDetail(providerId: string): ProviderDef | undefined {
  return getGlobalConfig().providers.find(
    (provider) => provider.id === providerId,
  );
}


function ensureConfigStoreReady(): void {
  if (configStoreReady) return;
  ensureDirectory(configRoot());
  ensureDirectory(projectConfigDir());

  const markerExists = fs.existsSync(migrationMarkerPath());
  const templateExists = fs.existsSync(templateConfigPath());
  const globalExists = fs.existsSync(globalConfigPath());

  if (!markerExists) {
    if (!templateExists && globalExists) {
      migrateLegacyJsonConfigIfNeeded();
    } else {
      if (!templateExists) {
        writeJsonAtomic(
          templateConfigPath(),
          prepareGlobalConfigForStorage(createDefaultGlobalConfig()),
          { preserveBackup: false },
        );
      }
      if (!globalExists) {
        writeJsonAtomic(
          globalConfigPath(),
          prepareGlobalConfigForStorage(createDefaultUserGlobalConfig()),
          { preserveBackup: false },
        );
      }
    }
  } else {
    if (!templateExists) {
      writeJsonAtomic(
        templateConfigPath(),
        prepareGlobalConfigForStorage(createDefaultGlobalConfig()),
        { preserveBackup: false },
      );
    }
    if (!globalExists) {
      writeJsonAtomic(
        globalConfigPath(),
        prepareGlobalConfigForStorage(createDefaultUserGlobalConfig()),
        { preserveBackup: false },
      );
    }
  }

  writeMigrationMarker();
  configStoreReady = true;
}

function migrateLegacyJsonConfigIfNeeded(): boolean {
  const stored = readGlobalConfigFile();
  if (!stored) return false;
  const split = splitMergedGlobalConfig(stored);
  writeJsonAtomic(
    templateConfigPath(),
    prepareGlobalConfigForStorage(split.template),
    { preserveBackup: false },
  );
  writeJsonAtomic(
    globalConfigPath(),
    prepareGlobalConfigForStorage(split.global),
    { preserveBackup: false },
  );
  return true;
}

function loadConfigLayers(includeSecrets: boolean): ConfigLayers {
  const template = readTemplateConfigFile() ?? createDefaultGlobalConfig();
  const global = readGlobalConfigFile() ?? createDefaultUserGlobalConfig();
  return {
    template: normalizeTemplateConfig(template, includeSecrets),
    global: normalizeUserGlobalConfig(global, includeSecrets),
  };
}

function readTemplateConfigFile(): GlobalConfig | null {
  return readJsonFile<GlobalConfig>(templateConfigPath());
}

function readGlobalConfigFile(): GlobalConfig | null {
  return readJsonFile<GlobalConfig>(globalConfigPath());
}

function splitMergedGlobalConfig(config: GlobalConfig): ConfigLayers {
  const templateBase = createDefaultGlobalConfig(config.updatedBy ?? "system");
  const globalBase = createDefaultUserGlobalConfig(
    config.updatedBy ?? "system",
  );

  const templateProviders = (config.providers ?? [])
    .filter((provider) => isTemplateProviderId(provider.id))
    .map(normalizeProviderDef);
  const userProviders = (config.providers ?? [])
    .filter((provider) => !isTemplateProviderId(provider.id))
    .map(normalizeProviderDef);

  const templateConnections: Record<string, ProviderConnection> = {};
  const userConnections: Record<string, ProviderConnection> = {};
  for (const [providerId, connection] of Object.entries(
    config.providerConnections ?? {},
  )) {
    if (isTemplateProviderId(providerId)) {
      templateConnections[providerId] = connection;
    } else {
      userConnections[providerId] = connection;
    }
  }

  return {
    template: {
      ...templateBase,
      version: config.version,
      providers: mergeProviderDefs(templateBase.providers, templateProviders),
      providerConnections: mergeProviderConnections(
        templateBase.providerConnections,
        templateConnections,
        true,
        templateBase.providers,
      ),
      updatedAt: config.updatedAt,
      updatedBy: config.updatedBy,
    },
    global: {
      ...globalBase,
      terminalShellPath: config.terminalShellPath ?? "",
      inputOptimizationModel: config.inputOptimizationModel ?? "",
      version: config.version,
      providers: userProviders,
      providerConnections: normalizeConnections(userConnections, true),
      defaultProviderId: normalizeDefaultProviderId(config.defaultProviderId),
      defaultApiProviderId:
        config.defaultApiProviderId || globalBase.defaultApiProviderId,
      gitLab: config.gitLab ?? globalBase.gitLab,
      webSearch: config.webSearch ?? globalBase.webSearch,
      limits: config.limits,
      features: config.features,
      updatedAt: config.updatedAt,
      updatedBy: config.updatedBy,
    },
  };
}

function withoutRetiredProviderSettings(config: GlobalConfig): GlobalConfig {
  const current = { ...config } as GlobalConfig & { enabledAcpProviderIds?: unknown };
  delete current.enabledAcpProviderIds;
  return current;
}

function normalizeTemplateConfig(
  config: GlobalConfig,
  includeSecrets: boolean,
): GlobalConfig {
  const defaults = createDefaultGlobalConfig(config.updatedBy ?? "system");
  const incomingProviders = (config.providers ?? []).filter((provider) =>
    isTemplateProviderId(provider.id),
  );
  const providers = mergeProviderDefs(defaults.providers, incomingProviders);
  const incomingConnections = pickConnections(
    config.providerConnections ?? {},
    TEMPLATE_PROVIDER_IDS,
  );
  const providerConnections = mergeProviderConnections(
    defaults.providerConnections,
    incomingConnections,
    includeSecrets,
  );
  return {
    ...defaults,
    ...withoutRetiredProviderSettings(config),
    providers,
    providerConnections,
    defaultProviderId: normalizeDefaultProviderId(config.defaultProviderId),
    defaultApiProviderId: normalizeApiProviderId(
      config.defaultApiProviderId,
      providers,
    ),
    mcpServers: normalizeMcpServers(
      config.mcpServers ?? defaults.mcpServers ?? [],
      includeSecrets,
    ),
    computerUse: normalizeComputerUseSettings(
      config.computerUse ?? defaults.computerUse,
      includeSecrets,
    ),
    gitLab: normalizeGitLabConfig(config.gitLab ?? defaults.gitLab, includeSecrets),
    webSearch: normalizeWebSearchConfig(
      config.webSearch ?? defaults.webSearch,
      includeSecrets,
    ),
  };
}

function normalizeUserGlobalConfig(
  config: GlobalConfig,
  includeSecrets: boolean,
): GlobalConfig {
  const defaults = createDefaultUserGlobalConfig(config.updatedBy ?? "system");
  const incomingProviders = (config.providers ?? []).filter(
    (provider) => !isTemplateProviderId(provider.id),
  );
  const providers = normalizeProviders(incomingProviders);
  const incomingConnections = pickConnections(
    config.providerConnections ?? {},
    providers.map((provider) => provider.id),
  );
  const providerConnections = normalizeConnections(
    incomingConnections,
    includeSecrets,
  );
  return {
    ...defaults,
    ...withoutRetiredProviderSettings(config),
    providers,
    providerConnections,
    defaultProviderId: normalizeDefaultProviderId(config.defaultProviderId),
    defaultApiProviderId:
      config.defaultApiProviderId || defaults.defaultApiProviderId,
    mcpServers: normalizeMcpServers(
      config.mcpServers ?? defaults.mcpServers ?? [],
      includeSecrets,
    ),
    computerUse: normalizeComputerUseSettings(
      config.computerUse ?? defaults.computerUse,
      includeSecrets,
    ),
    gitLab: normalizeGitLabConfig(config.gitLab ?? defaults.gitLab, includeSecrets),
    webSearch: normalizeWebSearchConfig(
      config.webSearch ?? defaults.webSearch,
      includeSecrets,
    ),
  };
}

function mergeGlobalConfigLayers(
  template: GlobalConfig,
  global: GlobalConfig,
  includeSecrets: boolean,
): GlobalConfig {
  const providers = mergeProviderDefs(template.providers, global.providers);
  const providerConnections = mergeProviderConnections(
    template.providerConnections,
    global.providerConnections,
    includeSecrets,
    providers,
  );
  const latest = pickLatestMetadata(template, global);
  
  
  const superCoding = global.superCoding ?? template.superCoding;
  return {
    version: Math.max(template.version ?? 1, global.version ?? 1),
    terminalShellPath: global.terminalShellPath ?? "",
    inputOptimizationModel: global.inputOptimizationModel ?? "",
    defaultImageModel: global.defaultImageModel,
    defaultVideoModel: global.defaultVideoModel,
    providers,
    defaultProviderId: normalizeDefaultProviderId(
      global.defaultProviderId ?? template.defaultProviderId,
    ),
    defaultApiProviderId: normalizeApiProviderId(
      global.defaultApiProviderId ?? template.defaultApiProviderId,
      providers,
    ),
    providerConnections,
    
    mcpServers: normalizeMcpServers(
      mergeBuiltinMcpServers(global.mcpServers ?? template.mcpServers ?? []),
      includeSecrets,
    ),
    computerUse: normalizeComputerUseSettings(
      global.computerUse ?? template.computerUse,
      includeSecrets,
    ),
    gitLab: normalizeGitLabConfig(
      global.gitLab ?? template.gitLab,
      includeSecrets,
    ),
    webSearch: normalizeWebSearchConfig(
      global.webSearch ?? template.webSearch,
      includeSecrets,
    ),
    
    superCoding: superCoding
      ? pruneSuperCodingConfig(superCoding, providers)
      : undefined,
    
    flow: global.flow ?? template.flow,
    sessionArchiveRetentionDays: global.sessionArchiveRetentionDays,
    memoryEnabled: global.memoryEnabled ?? template.memoryEnabled ?? true,
    limits: global.limits ?? template.limits,
    features: global.features ?? template.features,
    updatedAt: latest.updatedAt,
    updatedBy: latest.updatedBy,
  };
}

function applyGlobalConfigPatch(
  layers: ConfigLayers,
  patch: UpdateGlobalConfigRequest,
  updatedBy: string,
  updatedAt: string,
): ConfigLayers {
  const current = mergeGlobalConfigLayers(layers.template, layers.global, true);
  const templatePatchProviders = patch.providers?.filter((provider) =>
    isTemplateProviderId(provider.id),
  );
  const userPatchProviders = patch.providers?.filter(
    (provider) => !isTemplateProviderId(provider.id),
  );
  const templatePatchConnections = pickConnections(
    patch.providerConnections ?? {},
    TEMPLATE_PROVIDER_IDS,
  );
  const userProviderIds = new Set(
    (userPatchProviders?.length
      ? userPatchProviders
      : layers.global.providers
    ).map((provider) => provider.id),
  );
  const userPatchConnections = pickConnections(
    patch.providerConnections ?? {},
    userProviderIds,
  );

  const nextTemplateProviders = templatePatchProviders
    ? mergeProviderDefs(layers.template.providers, templatePatchProviders)
    : layers.template.providers;
  const nextTemplateConnections =
    templatePatchProviders || Object.keys(templatePatchConnections).length > 0
      ? mergeProviderConnections(
          layers.template.providerConnections,
          templatePatchConnections,
          true,
          nextTemplateProviders,
        )
      : layers.template.providerConnections;

  const nextGlobalProviders = userPatchProviders
    ? normalizeProviders(userPatchProviders)
    : layers.global.providers;
  const nextGlobalConnections =
    userPatchProviders || Object.keys(userPatchConnections).length > 0
      ? mergeProviderConnections(
          layers.global.providerConnections,
          userPatchConnections,
          true,
          nextGlobalProviders,
        )
      : layers.global.providerConnections;

  const globalTouched =
    patch.defaultImageModel !== undefined ||
    patch.defaultVideoModel !== undefined ||
    patch.inputOptimizationModel !== undefined ||
    patch.terminalShellPath !== undefined ||
    patch.sessionArchiveRetentionDays !== undefined ||
    patch.memoryEnabled !== undefined ||
    Boolean(patch.defaultProviderId) ||
    Boolean(patch.defaultApiProviderId) ||
    Boolean(patch.limits) ||
    Boolean(patch.features) ||
    Boolean(patch.webSearch) ||
    patch.superCoding !== undefined ||
    patch.flow !== undefined ||
    Boolean(patch.mcpServers) ||
    Boolean(patch.computerUse) ||
    Boolean(patch.gitLab) ||
    Boolean(userPatchProviders?.length) ||
    Object.keys(userPatchConnections).length > 0;
  const templateTouched =
    Boolean(templatePatchProviders?.length) ||
    Object.keys(templatePatchConnections).length > 0;

  const nextTemplate: GlobalConfig = {
    ...layers.template,
    providers: nextTemplateProviders,
    providerConnections: nextTemplateConnections,
    updatedAt: templateTouched ? updatedAt : layers.template.updatedAt,
    updatedBy: templateTouched ? updatedBy : layers.template.updatedBy,
    version: templateTouched
      ? layers.template.version + 1
      : layers.template.version,
  };

  const allProviders = mergeProviderDefs(
    nextTemplateProviders,
    nextGlobalProviders,
  );
  const allConnections = {
    ...nextTemplateConnections,
    ...nextGlobalConnections,
  };
  const requestedDefaultApiProviderId =
    patch.defaultApiProviderId ??
    autoSelectDefaultApiProvider(allProviders, allConnections) ??
    current.defaultApiProviderId;
  
  const resolvedDefaultApiProviderId = isApiProviderInList(
    allProviders,
    requestedDefaultApiProviderId,
  )
    ? requestedDefaultApiProviderId
    : (autoSelectDefaultApiProvider(allProviders, allConnections) ??
      allProviders.find((provider) => provider.kind === "api")?.id ??
      "openai");

  
  
  const requestedSuperCoding = patch.superCoding ?? current.superCoding;
  const nextSuperCoding = requestedSuperCoding
    ? pruneSuperCodingConfig(requestedSuperCoding, allProviders)
    : undefined;

  const nextGlobal: GlobalConfig = {
    ...layers.global,
    defaultImageModel: patch.defaultImageModel !== undefined ? patch.defaultImageModel : current.defaultImageModel,
    defaultVideoModel: patch.defaultVideoModel !== undefined ? patch.defaultVideoModel : current.defaultVideoModel,
    inputOptimizationModel:
      patch.inputOptimizationModel ?? current.inputOptimizationModel ?? "",
    terminalShellPath:
      patch.terminalShellPath ?? current.terminalShellPath ?? "",
    providers: nextGlobalProviders,
    providerConnections: nextGlobalConnections,
    defaultProviderId: normalizeDefaultProviderId(
      patch.defaultProviderId ?? current.defaultProviderId,
    ),
    defaultApiProviderId: resolvedDefaultApiProviderId,
    mcpServers: patch.mcpServers
      ? mergeMcpSecrets(patch.mcpServers, current.mcpServers)
      : layers.global.mcpServers ?? [],
    computerUse: patch.computerUse
      ? prepareComputerUseForStorage(
          mergeComputerUsePatch(current.computerUse, patch.computerUse),
          current.computerUse,
        )
      : current.computerUse,
    gitLab: patch.gitLab
      ? mergeGitLabConfigPatch(current.gitLab, patch.gitLab)
      : current.gitLab,
    webSearch: patch.webSearch
      ? mergeWebSearchConfig(current.webSearch, patch.webSearch)
      : current.webSearch,
    superCoding: nextSuperCoding,
    flow: patch.flow ?? current.flow,
    sessionArchiveRetentionDays:
      patch.sessionArchiveRetentionDays !== undefined
        ? patch.sessionArchiveRetentionDays
        : current.sessionArchiveRetentionDays,
    memoryEnabled:
      patch.memoryEnabled !== undefined
        ? patch.memoryEnabled
        : (current.memoryEnabled ?? true),
    limits: patch.limits
      ? { ...current.limits, ...patch.limits }
      : current.limits,
    features: patch.features
      ? { ...current.features, ...patch.features }
      : current.features,
    updatedAt: globalTouched ? updatedAt : layers.global.updatedAt,
    updatedBy: globalTouched ? updatedBy : layers.global.updatedBy,
    version: globalTouched ? layers.global.version + 1 : layers.global.version,
  };

  return { template: nextTemplate, global: nextGlobal };
}

function normalizeProjectConfig(
  config: ProjectConfig,
  includeSecrets: boolean,
): ProjectConfig {
  return {
    ...config,
    providerConnection: config.providerConnection
      ? normalizeProviderConnection(config.providerConnection, includeSecrets)
      : config.providerConnection,
  };
}

function normalizeProviders(providers: ProviderDef[]): ProviderDef[] {
  const map = new Map<string, ProviderDef>();
  for (const provider of providers) {
    if (!isKnownProviderId(provider.id)) continue;
    if (isTemplateProviderId(provider.id)) continue;
    map.set(provider.id, normalizeProviderDef(provider));
  }
  return Array.from(map.values());
}

function normalizeProviderDef(provider: ProviderDef): ProviderDef {
  return {
    ...provider,
    kind: "api",
    status:
      provider.status === "inactive"
        ? "inactive"
        : provider.status === "experimental"
          ? "experimental"
          : "live",
    models: Array.isArray(provider.models) ? provider.models : [],
  };
}

function isTemplateProviderId(providerId: string): boolean {
  return TEMPLATE_PROVIDER_IDS.has(providerId);
}

function mergeProviderDefs(
  existing: ProviderDef[],
  incoming: ProviderDef[],
): ProviderDef[] {
  const map = new Map<string, ProviderDef>();
  for (const provider of existing) {
    map.set(provider.id, normalizeProviderDef(provider));
  }
  for (const provider of incoming) {
    if (!isKnownProviderId(provider.id)) continue;
    map.set(provider.id, normalizeProviderDef(provider));
  }
  return Array.from(map.values());
}

function preserveApiKey(
  connection: ProviderConnection,
  existing?: ProviderConnection,
): ProviderConnection {
  if (connection.apiKey) return connection;
  if (!existing?.apiKey) return connection;
  if (connection.apiKeyMasked || !("apiKey" in connection)) {
    return {
      ...connection,
      apiKey: existing.apiKey,
      apiKeyMasked: existing.apiKeyMasked,
    };
  }
  return connection;
}

function mergeProviderConnections(
  existing: Record<string, ProviderConnection>,
  incoming: Record<string, ProviderConnection>,
  includeSecrets: boolean,
  providers?: ProviderDef[],
): Record<string, ProviderConnection> {
  const allowedIds = providers
    ? new Set(providers.map((provider) => provider.id))
    : new Set<string>([...Object.keys(existing), ...Object.keys(incoming)]);
  const result: Record<string, ProviderConnection> = {};

  const merged = { ...existing, ...incoming };
  for (const [providerId, connection] of Object.entries(merged)) {
    if (!isApiProviderId(providerId)) continue;
    if (!allowedIds.has(providerId)) continue;
    const prev = existing[providerId];
    const preserved = preserveApiKey(connection, prev);
    result[providerId] = normalizeProviderConnection(preserved, includeSecrets);
  }

  return result;
}

function normalizeConnections(
  connections: Record<string, ProviderConnection>,
  includeSecrets: boolean,
): Record<string, ProviderConnection> {
  const result: Record<string, ProviderConnection> = {};
  for (const [providerId, connection] of Object.entries(connections)) {
    if (!isApiProviderId(providerId)) continue;
    result[providerId] = normalizeProviderConnection(
      connection,
      includeSecrets,
    );
  }
  return result;
}

function pickConnections(
  connections: Record<string, ProviderConnection>,
  allowedIds: Iterable<string>,
): Record<string, ProviderConnection> {
  const allowed = new Set(allowedIds);
  const result: Record<string, ProviderConnection> = {};
  for (const [providerId, connection] of Object.entries(connections)) {
    if (!allowed.has(providerId)) continue;
    result[providerId] = connection;
  }
  return result;
}

function pickLatestMetadata(
  left: Pick<GlobalConfig, "updatedAt" | "updatedBy">,
  right: Pick<GlobalConfig, "updatedAt" | "updatedBy">,
): Pick<GlobalConfig, "updatedAt" | "updatedBy"> {
  return right.updatedAt >= left.updatedAt
    ? { updatedAt: right.updatedAt, updatedBy: right.updatedBy }
    : { updatedAt: left.updatedAt, updatedBy: left.updatedBy };
}

function normalizeProviderConnection(
  connection: ProviderConnection,
  includeSecrets: boolean,
): ProviderConnection {
  const apiKey = includeSecrets ? decryptSecret(connection.apiKey) : undefined;
  const apiKeyMasked =
    connection.apiKeyMasked ??
    (includeSecrets || !isEncryptedSecret(connection.apiKey)
      ? maskSecret(connection.apiKey)
      : "****");
  return {
    ...connection,
    ...(apiKey ? { apiKey } : {}),
    ...(apiKeyMasked ? { apiKeyMasked } : {}),
    ...(!includeSecrets ? { apiKey: undefined } : {}),
  };
}

function normalizeComputerUseSettings(
  settings: GlobalComputerUseSettings | undefined,
  includeSecrets: boolean,
): GlobalComputerUseSettings | undefined {
  if (!settings) return undefined;
  const jev = settings.jev;
  const decrypted = includeSecrets ? decryptSecret(jev?.apiKey) : undefined;
  const masked = jev?.apiKeyMasked ?? maskSecret(jev?.apiKey);
  return {
    enabled: settings.enabled === true,
    strategy: settings.strategy ?? "auto",
    perception: settings.perception ?? "disabled",
    ...(jev
      ? {
          jev: {
            ...jev,
            enabled: jev.enabled === true,
            fallback: jev.fallback ?? "fail_closed",
            ...(decrypted ? { apiKey: decrypted } : {}),
            ...(masked ? { apiKeyMasked: masked } : {}),
            ...(!includeSecrets ? { apiKey: undefined } : {}),
          },
        }
      : {}),
  };
}

function normalizeGitLabConfig(
  settings: GitLabConfig | undefined,
  includeSecrets: boolean,
): GitLabConfig {
  const accounts = new Map<string, GitLabAccount>();
  for (const account of settings?.accounts ?? []) {
    const host = normalizeGitLabHost(account.host);
    if (!host) continue;
    const decrypted = includeSecrets ? decryptSecret(account.token) : undefined;
    const tokenMasked = account.tokenMasked ?? maskSecret(account.token);
    accounts.set(host, {
      host,
      ...(decrypted ? { token: decrypted } : {}),
      ...(tokenMasked ? { tokenMasked } : {}),
      ...(!includeSecrets ? { token: undefined } : {}),
    });
  }
  return { accounts: Array.from(accounts.values()).sort((a, b) => a.host.localeCompare(b.host)) };
}

function mergeGitLabConfigPatch(
  current: GitLabConfig | undefined,
  patch: GitLabConfig,
): GitLabConfig {
  const previous = new Map(
    (current?.accounts ?? []).map((account) => [normalizeGitLabHost(account.host), account]),
  );
  const accounts = patch.accounts.map((account) => {
    const host = normalizeGitLabHost(account.host);
    const existing = previous.get(host);
    const token = account.token === undefined ? existing?.token : account.token;
    return { host, ...(token ? { token, tokenMasked: maskSecret(token) } : {}) };
  });
  return { accounts };
}

function mergeComputerUsePatch(
  current: GlobalComputerUseSettings | undefined,
  patch: GlobalComputerUseSettings,
): GlobalComputerUseSettings {
  const jev = patch.jev ? { ...current?.jev, ...patch.jev } : current?.jev;
  return { ...current, ...patch, ...(jev ? { jev } : {}) };
}

function prepareComputerUseForStorage(
  settings: GlobalComputerUseSettings | undefined,
  current: GlobalComputerUseSettings | undefined,
): GlobalComputerUseSettings | undefined {
  if (!settings) return undefined;
  const jev = settings.jev;
  if (!jev) return { ...settings };
  const stored = current?.jev?.apiKey;
  if (jev.apiKey === "") {
    return { ...settings, jev: { ...jev, apiKey: undefined, apiKeyMasked: undefined } };
  }
  if (jev.apiKey === undefined) {
    return {
      ...settings,
      jev: {
        ...jev,
        apiKey: stored ? encryptSecret(stored) : undefined,
        apiKeyMasked: stored ? maskSecret(stored) : jev.apiKeyMasked,
      },
    };
  }
  const encrypted = encryptSecret(jev.apiKey);
  return {
    ...settings,
    jev: {
      ...jev,
      ...(encrypted
        ? { apiKey: encrypted, apiKeyMasked: maskSecret(jev.apiKey) }
        : { apiKey: undefined, apiKeyMasked: undefined }),
    },
  };
}

function normalizeMcpServers(
  servers: McpServerConfig[] | undefined,
  includeSecrets: boolean,
): McpServerConfig[] {
  if (!servers) return [];
  const decryptMap = (values: Record<string, string> | undefined) =>
    values
      ? Object.fromEntries(
          Object.entries(values).map(([key, value]) => [
            key,
            decryptSecret(value) ?? value,
          ]),
        )
      : undefined;
  if (includeSecrets) {
    return servers.map((server) => {
      if (server.builtin) return server;
      const env = decryptMap(server.env);
      const headers = decryptMap(server.headers);
      return {
        ...server,
        ...(env ? { env } : {}),
        ...(headers ? { headers } : {}),
      };
    });
  }
  return servers.map((server) => {
    
    if (server.builtin) {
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
  });
}

function prepareMcpServersForStorage(
  servers: McpServerConfig[],
): McpServerConfig[] {
  const encryptMap = (values: Record<string, string> | undefined) =>
    values
      ? Object.fromEntries(
          Object.entries(values).map(([key, value]) => [
            key,
            encryptSecret(value) ?? value,
          ]),
        )
      : undefined;
  return servers.map((server) => {
    if (server.builtin) return server;
    const env = encryptMap(server.env);
    const headers = encryptMap(server.headers);
    return {
      ...server,
      ...(env ? { env } : {}),
      ...(headers ? { headers } : {}),
    };
  });
}

function prepareGlobalConfigForStorage(config: GlobalConfig): GlobalConfig {
  return {
    ...withoutRetiredProviderSettings(config),
    mcpServers: prepareMcpServersForStorage(
      persistBuiltinMcpState(config.mcpServers ?? []),
    ),
    gitLab: prepareGitLabConfigForStorage(config.gitLab),
    webSearch: prepareWebSearchConfigForStorage(config.webSearch),
    providerConnections: prepareProviderConnectionsForStorage(
      config.providerConnections,
    ),
  };
}

function prepareGitLabConfigForStorage(
  settings: GitLabConfig | undefined,
): GitLabConfig | undefined {
  if (!settings) return undefined;
  return {
    accounts: settings.accounts
      .map((account) => {
        const host = normalizeGitLabHost(account.host);
        if (!host || !account.token) return { host };
        const encrypted = encryptSecret(account.token);
        return {
          host,
          ...(encrypted ? { token: encrypted, tokenMasked: maskSecret(account.token) } : {}),
        };
      })
      .filter((account) => Boolean(account.host)),
  };
}

function prepareProjectConfigForStorage(config: ProjectConfig): ProjectConfig {
  return {
    ...config,
    providerConnection: config.providerConnection
      ? prepareProviderConnectionForStorage(
          config.providerConnection,
          undefined,
        )
      : config.providerConnection,
  };
}

function prepareProviderConnectionsForStorage(
  connections: Record<string, ProviderConnection>,
): Record<string, ProviderConnection> {
  return Object.fromEntries(
    Object.entries(connections).map(([providerId, connection]) => [
      providerId,
      prepareProviderConnectionForStorage(connection, undefined),
    ]),
  );
}

function prepareProjectConnectionForStorage(
  patch: ProviderConnection | null | undefined,
  current: ProviderConnection | null | undefined,
): ProviderConnection | null | undefined {
  if (patch === null || patch === undefined) return patch;
  return prepareProviderConnectionForStorage(patch, current ?? undefined);
}

function prepareProviderConnectionForStorage(
  patch: ProviderConnection,
  current: ProviderConnection | undefined,
): ProviderConnection {
  if (!("apiKey" in patch) && current?.apiKey) {
    return {
      ...patch,
      apiKey: encryptSecret(current.apiKey),
      apiKeyMasked: maskSecret(current.apiKey),
    };
  }

  if (patch.apiKeyMasked && !patch.apiKey) {
    return {
      ...patch,
      apiKey: current?.apiKey ? encryptSecret(current.apiKey) : undefined,
      apiKeyMasked: current?.apiKey
        ? maskSecret(current.apiKey)
        : patch.apiKeyMasked,
    };
  }

  const encrypted = encryptSecret(patch.apiKey);
  return {
    ...patch,
    ...(encrypted
      ? { apiKey: encrypted, apiKeyMasked: maskSecret(patch.apiKey) }
      : { apiKey: undefined, apiKeyMasked: undefined }),
  };
}

function normalizeDefaultProviderId(providerId?: string | null): string {
  return providerId && isApiProviderId(providerId) ? providerId : "openai";
}

function autoSelectDefaultApiProvider(
  providers: ProviderDef[],
  connections: Record<string, ProviderConnection>,
): string | null {
  const configured = providers.filter(
    (p) =>
      p.kind === "api" && p.status !== "inactive" && connections[p.id]?.apiKey,
  );
  return configured.length === 1 ? configured[0].id : null;
}

function isApiProviderInList(
  providers: ProviderDef[],
  providerId: string | undefined,
): boolean {
  if (!providerId) return false;
  return providers.some(
    (provider) => provider.kind === "api" && provider.id === providerId,
  );
}

function normalizeApiProviderId(
  providerId?: string | null,
  providers: ProviderDef[] = BUILTIN_PROVIDERS,
): string {
  const resolved = providers.find(
    (provider) => provider.kind === "api" && provider.id === providerId,
  );
  if (resolved) return resolved.id;
  const fallback = providers.find((provider) => provider.kind === "api");
  return fallback?.id ?? "openai";
}

function isBuiltinApiProviderId(
  providerId: string,
): providerId is "openai" | "anthropic" {
  return providerId === "openai" || providerId === "anthropic";
}

function isCustomApiProviderId(providerId: string): boolean {
  return (
    providerId.startsWith(CUSTOM_API_PROVIDER_PREFIX) &&
    providerId.length > CUSTOM_API_PROVIDER_PREFIX.length
  );
}

function isApiProviderId(providerId: string): boolean {
  return (
    isBuiltinApiProviderId(providerId) || isCustomApiProviderId(providerId)
  );
}

function isKnownProviderId(providerId: string): boolean {
  return isApiProviderId(providerId);
}



function findProvider(
  providers: ProviderDef[],
  id: string,
): ProviderDef | undefined {
  return providers.find((provider) => provider.id === id);
}

function findModel(
  provider: ProviderDef | undefined,
  modelId: string,
): ProviderModelDef | undefined {
  if (!provider) return undefined;
  return provider.models.find((model) => model.id === modelId);
}

function createFallbackProvider(id: string): ProviderDef {
  return {
    id,
    label: id,
    status: "inactive",
    kind: "api",
    caps: { canFollowUp: false, canCancel: false },
    models: [{ id: `${id}-default`, label: `${id} Default`, isDefault: true }],
  };
}

function ensureDirectory(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

const isJsonFileValid = isValidJsonFile;








interface JsonReadCacheEntry {
  ino: number;
  size: number;
  mtimeMs: number;
  value: unknown;
}
const jsonReadCache = new Map<string, JsonReadCacheEntry>();

function invalidateJsonReadCache(filePath?: string): void {
  if (filePath === undefined) jsonReadCache.clear();
  else jsonReadCache.delete(filePath);
}


export function resetConfigReadCacheForTests(): void {
  invalidateJsonReadCache();
}

function readCachedJson<T>(filePath: string): T {
  const stat = fs.statSync(filePath);
  const cached = jsonReadCache.get(filePath);
  if (
    cached &&
    cached.ino === stat.ino &&
    cached.size === stat.size &&
    cached.mtimeMs === stat.mtimeMs
  )
    return structuredClone(cached.value) as T;
  const value = JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  jsonReadCache.set(filePath, {
    ino: stat.ino,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    value,
  });
  return structuredClone(value);
}

function readJsonFile<T>(filePath: string): T | null {
  const backupPath = backupPathOf(filePath);

  if (!fs.existsSync(filePath)) {
    if (fs.existsSync(backupPath) && isJsonFileValid(backupPath)) {
      const parsed = JSON.parse(fs.readFileSync(backupPath, "utf8")) as T;
      writeJsonAtomic(filePath, parsed, { preserveBackup: false });
      logger.warn(
        { filePath },
        "[config] restored missing json file from backup",
      );
      return parsed;
    }
    return null;
  }

  try {
    return readCachedJson<T>(filePath);
  } catch (err) {
    invalidateJsonReadCache(filePath);
    if (fs.existsSync(backupPath) && isJsonFileValid(backupPath)) {
      const parsed = JSON.parse(fs.readFileSync(backupPath, "utf8")) as T;
      writeJsonAtomic(filePath, parsed, { preserveBackup: false });
      logger.warn({ filePath }, "[config] repaired json file from backup");
      return parsed;
    }
    const message = err instanceof Error ? err.message : String(err);
    logger.error(
      { filePath, err: message },
      "[config] failed to read json file",
    );
    throw err;
  }
}

function writeJsonAtomic(
  filePath: string,
  data: unknown,
  options?: { preserveBackup?: boolean },
): void {
  writeJsonFilesAtomicLogged([{ filePath, data }], options);
}

function writeJsonFilesAtomicLogged(
  entries: Array<{ filePath: string; data: unknown }>,
  options?: { preserveBackup?: boolean },
): void {
  try {
    if (entries.length === 1)
      writeJsonFileAtomic(entries[0].filePath, entries[0].data, options);
    else writeJsonFilesAtomic(entries, options);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(
      { filePaths: entries.map((entry) => entry.filePath), err: message },
      "[config] failed to write json file",
    );
    throw err;
  } finally {
    for (const entry of entries) invalidateJsonReadCache(entry.filePath);
  }
}

function writeMigrationMarker(): void {
  const marker = {
    source: "json",
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(migrationMarkerPath(), marker, { preserveBackup: false });
}

function globalConfigPath(): string {
  return path.join(configRoot(), GLOBAL_CONFIG_FILE);
}

function templateConfigPath(): string {
  return path.join(configRoot(), TEMPLATE_CONFIG_FILE);
}

function migrationMarkerPath(): string {
  return path.join(configRoot(), MIGRATION_MARKER_FILE);
}

function projectConfigDir(): string {
  return path.join(configRoot(), PROJECT_CONFIG_DIR);
}

function projectConfigPath(projectId: string): string {
  return path.join(projectConfigDir(), `${encodeURIComponent(projectId)}.json`);
}

function configRoot(): string {
  return path.join(resolveDataRoot(), "config");
}

function resolveDataRoot(): string {
  return path.isAbsolute(DATA_ROOT)
    ? DATA_ROOT
    : path.resolve(process.cwd(), DATA_ROOT);
}
