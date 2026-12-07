import { mediaAdapterSchema, mediaCapabilitiesSchema, mediaSelectionSchema } from "../../modules/media/schema.js";
import { mcpExtensionSchema } from "../../modules/extensions/schemas.js";
import { isBuiltinMcpServerId, BUILTIN_MCP_SERVER_IDS } from "../../infrastructure/runtime/config/builtin-mcp-servers.js";
import path from "node:path";
import { listFileOpeners, resolveFileOpener } from "../../infrastructure/file-openers/index.js";
import { Hono } from "hono";
import {
  systemTerminalShell,
  validateTerminalShellPath,
} from "../../infrastructure/terminals/terminal-shell.js";
import * as z from "zod/v4";
import { FLOW_ROUTER_REASONING_EFFORTS } from "../../../../packages/contracts/flow.js";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import {
  deleteProjectConfig,
  getEffectiveConfigForDisplay,
  getGlobalConfig,
  getGlobalConfigFilePath,
  getProjectConfig,
  listAvailableProviders,
  updateGlobalConfig,
  upsertProjectConfig,
} from "../../infrastructure/runtime/config/config-store.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import {
  applyMemoryEnabled,
  applyMemorySettings,
  memorySettingsView,
} from "../../composition/memory.js";
import {
  discoverAiApiModels,
  normalizeJevBaseUrl,
  resolveAiApiKey,
  validationError,
} from "../../infrastructure/llm-runtime/ai-api-models.js";
import { normalizeProviderBaseUrl } from "../../infrastructure/llm-runtime/provider-base-url.js";
import {
  workspaceLocationHostPath,
  type WorkspaceLocation,
} from "../../modules/workspace-location.js";
import type {
  ApiFormat,
  GlobalConfig,
  UpdateGlobalConfigRequest,
} from "../../infrastructure/runtime/config/config-types.js";
import { mergeMediaModelsIntoProviders } from "../../modules/media/catalog.js";
import { readCcSwitchProviders } from "../../infrastructure/cc-switch/cc-switch-source.js";
import { discoverLocalMcpServers, maskMcpDiscoverySecrets } from "../../infrastructure/mcp/mcp-discovery.js";
import { mcpClientManager } from "../../infrastructure/mcp/mcp-client-manager.js";
import { mapCcSwitchRecords } from "../../modules/llm-providers/cc-switch-mapping.js";
import {
  buildPreview,
  importCcSwitchProviders,
} from "../../modules/llm-providers/cc-switch-import.js";
import {
  SUPER_MIN_CONCURRENT,
  SUPER_MIN_MAX_NODES,
  SUPER_MODEL_TAGS,
  SUPER_TASK_TYPES,
} from "../../../../packages/contracts/super-coding.js";
import { beginWebSearchOAuth } from "../../modules/web-search/oauth.js";
import { gitLabHost, validateGitLabAccount } from '../../modules/remote-pr/gitlab-api.js';
import { GitMrError } from '../../modules/git-mr/errors.js';

export const configRoutes = new Hono();

const BUILTIN_API_PROVIDER_IDS = ["openai", "anthropic"] as const;
const CUSTOM_API_PROVIDER_PREFIX = "custom-api:";

const MAX_USER_MCP_SERVERS = 64;
const REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

configRoutes.post("/web-search/oauth/start", (c) => {
  try {
    const redirectUri = new URL("/oauth/web-search/callback", c.req.url).href;
    return c.json(beginWebSearchOAuth(redirectUri));
  } catch (error) {
    return c.json(
      { error: error instanceof Error ? error.message : String(error) },
      400,
    );
  }
});

const providerConnectionSchema = z
  .object({
    providerId: z.string().min(1),
    mediaAdapter: mediaAdapterSchema.optional(),
    baseUrl: z.string().optional(),
    apiKey: z.string().optional(),
    apiKeyMasked: z.string().optional(),
    extra: z.record(z.string(), z.unknown()).superRefine((extra, context) => {
      const limit = extra.maxOutputTokens;
      if (limit !== undefined && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 10_000_000))
        context.addIssue({ code: "custom", path: ["maxOutputTokens"], message: "Output limit must be a positive integer up to 10,000,000." });
    }).optional(),
  })
  .passthrough();

const providerDefSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  status: z.enum(["live", "experimental", "inactive"]),
  kind: z.literal("api"),
  caps: z.object({
    canFollowUp: z.boolean(),
    canCancel: z.boolean(),
  }),
  models: z.array(
    z.object({
      id: z.string().min(1),
      label: z.string().min(1),
      isDefault: z.boolean().optional(),
      media: mediaCapabilitiesSchema.optional(),
      capabilities: z.array(z.enum(["chat", "image_generation", "video_generation"])).min(1).optional(),
      maxTokens: z.number().int().positive().max(10_000_000).optional(),
      inputLimit: z.number().int().positive().max(10_000_000).optional(),
      contextLimit: z.number().int().positive().max(10_000_000).optional(),
      inputModalities: z
        .array(z.enum(["text", "image", "audio", "video", "file"]))
        .optional(),
      outputModalities: z
        .array(z.enum(["text", "image", "audio", "video", "file"]))
        .optional(),
    }).superRefine((model, context) => {
      for (const [capability, output] of [
        ["image_generation", "image"],
        ["video_generation", "video"],
      ] as const) {
        if (model.capabilities?.includes(capability) &&
            !model.media?.operations.some((operation) => operation.endsWith(output))) {
          context.addIssue({
            code: "custom",
            path: ["media", "operations"],
            message: `${model.id} does not declare an operation for ${capability}.`,
          });
        }
      }
    }),
  ),
  connectionSchema: z.record(z.string(), z.unknown()).optional(),
});

const webSearchAuthSchema = z
  .object({
    type: z.enum(["none", "api-key", "bearer", "oauth2"]),
    headerName: z.string().trim().min(1).max(128).optional(),
    tokenPrefix: z.string().max(128).optional(),
    apiKey: z.string().max(16_384).optional(),
    apiKeyMasked: z.string().max(256).optional(),
    bearerToken: z.string().max(16_384).optional(),
    bearerTokenMasked: z.string().max(256).optional(),
    authorizationUrl: z.string().url().optional(),
    tokenUrl: z.string().url().optional(),
    clientId: z.string().max(4096).optional(),
    clientSecret: z.string().max(16_384).optional(),
    clientSecretMasked: z.string().max(256).optional(),
    scopes: z.array(z.string().trim().min(1).max(512)).max(64).optional(),
    accessToken: z.string().max(32_768).optional(),
    accessTokenMasked: z.string().max(256).optional(),
    refreshToken: z.string().max(32_768).optional(),
    refreshTokenMasked: z.string().max(256).optional(),
    expiresAt: z.number().int().nonnegative().optional(),
  })
  .strict();

const webSearchConfigSchema = z
  .object({
    routing: z.enum(["auto", "remote", "local", "disabled"]),
    remote: z
      .object({
        externalWebAccess: z.boolean(),
        searchContextSize: z.enum(["low", "medium", "high"]),
      })
      .strict(),
    local: z
      .object({
        engine: z.enum(["duckduckgo", "brave", "tavily", "custom"]),
        endpoint: z.string().url().optional(),
        method: z.enum(["GET", "POST"]).optional(),
        queryParam: z.string().trim().min(1).max(128).optional(),
        resultPath: z.string().trim().max(512).optional(),
        titleField: z.string().trim().max(128).optional(),
        urlField: z.string().trim().max(128).optional(),
        snippetField: z.string().trim().max(128).optional(),
        auth: webSearchAuthSchema,
      })
      .strict(),
  })
  .strict();

const gitLabAccountSchema = z
  .object({
    host: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .transform((value, ctx) => {
        try { return gitLabHost(value); }
        catch { ctx.addIssue({ code: 'custom', message: 'Invalid GitLab host' }); return z.NEVER; }
      }),
    token: z.string().trim().max(32_768).refine(value => !/[\r\n]/.test(value) && !value.startsWith('enc:v1:'), 'Invalid token').optional(),
    tokenMasked: z.string().max(256).optional(),
  })
  .strict();

const gitLabConfigSchema = z
  .object({ accounts: z.array(gitLabAccountSchema).max(32) })
  .strict()
  .refine(value => new Set(value.accounts.map(account => account.host)).size === value.accounts.length, 'Duplicate GitLab host');

configRoutes.post('/gitlab/validate', async (c) => {
  try {
    const input = gitLabAccountSchema.omit({ tokenMasked: true }).parse(await c.req.json());
    return c.json(await validateGitLabAccount(input.host, input.token));
  } catch (error) {
    if (error instanceof GitMrError) return c.json({ error: error.message, code: error.code }, error.status as 400 | 403 | 404 | 502);
    return c.json({ error: 'GitLab 登录配置无效。' }, 400);
  }
});


const builtinMcpServerStateSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(256),
    command: z.literal(""),
    enabled: z.boolean().optional(),
  })
  .refine(
    (value) => isBuiltinMcpServerId(value.id),
    "Unknown built-in MCP server id",
  );

const globalMcpServerSchema = z.union([
  mcpExtensionSchema,
  builtinMcpServerStateSchema,
]).and(
  
  
  z.object({
    enabledIntent: z.boolean().optional(),
  }),
);

const globalConfigPatchSchema = z
  .object({
    terminalShellPath: z.string().trim().max(4096).optional(),
    inputOptimizationModel: z.string().trim().max(512).optional(),
    defaultImageModel: mediaSelectionSchema.nullable().optional(),
    defaultVideoModel: mediaSelectionSchema.nullable().optional(),
    providers: z.array(providerDefSchema).optional(),
    defaultProviderId: z.string().min(1).refine(isApiProviderId, "Only API providers are supported").optional(),
    defaultApiProviderId: z.string().min(1).optional(),
    providerConnections: z
      .record(z.string(), providerConnectionSchema)
      .optional(),
    
    
    
    mcpServers: z
      .array(globalMcpServerSchema)
      .max(MAX_USER_MCP_SERVERS + BUILTIN_MCP_SERVER_IDS.size)
      .refine(
        (servers) =>
          servers.filter((server) => !isBuiltinMcpServerId(server.id)).length <=
          MAX_USER_MCP_SERVERS,
        `At most ${MAX_USER_MCP_SERVERS} user-defined MCP servers are supported`,
      )
      .optional(),
    computerUse: z
      .object({
        enabled: z.boolean().optional(),
        strategy: z.enum(["auto", "direct", "jev"]).optional(),
        perception: z.enum(["disabled", "auto", "required"]).optional(),
        jev: z
          .object({
            enabled: z.boolean().optional(),
            fallback: z.enum(["direct", "fail_closed"]).optional(),
            providerId: z.string().trim().max(512).nullable().optional(),
            model: z.string().trim().max(512).nullable().optional(),
            apiKey: z.string().max(4096).optional(),
            apiKeyMasked: z.string().max(64).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    gitLab: gitLabConfigSchema.optional(),
    webSearch: webSearchConfigSchema.optional(),
    superCoding: z
      .object({
        models: z
          .array(
            z
              .object({
                id: z.string().trim().min(1).max(512),
                label: z.string().trim().min(1).max(512),
                enabled: z.boolean(),
                tags: z
                  .array(z.enum(SUPER_MODEL_TAGS))
                  .max(SUPER_MODEL_TAGS.length),
                effort: z.enum(["high", "xhigh", "max"]).optional(),
              })
              .strict(),
          )
          .max(64),
        routes: z
          .array(
            z
              .object({
                taskTypes: z.array(z.enum(SUPER_TASK_TYPES)).min(1),
                model: z.string().trim().min(1).max(512),
              })
              .strict(),
          )
          .max(32),
        defaultModel: z.string().trim().max(512),
        maxNodes: z.number().int().min(SUPER_MIN_MAX_NODES),
        maxConcurrent: z.number().int().min(SUPER_MIN_CONCURRENT),
      })
      .strict()
      .optional(),
    flow: z
      .object({
        enabled: z.boolean().optional(),
        memberAgent: z.boolean().optional(),
        router: z
          .object({
            model: z.string().trim().max(512).nullable().optional(),
            reasoningEffort: z.enum(FLOW_ROUTER_REASONING_EFFORTS).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    sessionArchiveRetentionDays: z
      .union([z.number().int().min(1).max(3650), z.null()])
      .optional(),
    memoryEnabled: z.boolean().optional(),
    memoryProfilesEnabled: z.boolean().optional(),
    memoryCorrectionsEnabled: z.boolean().optional(),
    memorySubjectId: z.string().trim().min(1).max(64).optional(),
    limits: z
      .object({
        maxAgentsPerProject: z.number().int().positive(),
        agentTimeoutMs: z.number().int().positive(),
      })
      .partial()
      .optional(),
    features: z
      .object({
        allowProjectConnectionOverride: z.boolean(),
      })
      .partial()
      .optional(),
  })
  .strict();

const aiApiValidateSchema = z.object({
  providerId: z.string().min(1).optional(),
  format: z.enum(["openai", "openai-responses", "anthropic", "jev"]),
  baseUrl: z.string().url(),
  apiKey: z.string().min(1).optional(),
  model: z.string().min(1),
});

const aiApiModelsDiscoverSchema = z.object({
  providerId: z.string().min(1).optional(),
  format: z.enum(["openai", "openai-responses", "anthropic", "jev"]),
  baseUrl: z.string().url(),
  apiKey: z.string().min(1).optional(),
});

configRoutes.get("/terminal-shell", (c) => {
  return c.json({ defaultPath: systemTerminalShell() });
});

configRoutes.get("/mcp/discovery", (c) => {
  try {
    
    
    return c.json(maskMcpDiscoverySecrets(discoverLocalMcpServers()));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err: message }, "[config] global MCP discovery failed");
    return c.json({ error: message }, 500);
  }
});

configRoutes.get("/global", (c) => {
  const config = getGlobalConfig();
  return c.json({
    config: {
      ...config,
      ...memorySettingsView(),
      providers: mergeMediaModelsIntoProviders(config),
    },
  });
});






function refreshProviderWindowsAfterSave(): void {
  void import("../../modules/agent-runtime/analytics-service.js")
    .then(({ refreshProviderContextLimits }) => refreshProviderContextLimits())
    .catch((error) =>
      logger.warn({ error }, "[config] context window refresh failed"),
    );
}

configRoutes.put("/global", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const updatedBy =
    c.req.header("X-User-Name") ?? c.req.header("X-User-Id") ?? "api";

  let parsed: UpdateGlobalConfigRequest & {
    memoryProfilesEnabled?: boolean;
    memoryCorrectionsEnabled?: boolean;
    memorySubjectId?: string;
  };
  try {
    parsed = validateGlobalConfigPatch(body);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn({ err: message }, "[config] global config update rejected");
    return c.json({ error: message }, 400);
  }

  try {
    const memoryPatch = memorySettingsPatchOf(parsed);
    if (Object.keys(memoryPatch).length) {
      
      await applyMemorySettings(memoryPatch);
    }
    const config = updateGlobalConfig(parsed, updatedBy);
    if (parsed.providers) refreshProviderWindowsAfterSave();
    
    
    if (parsed.mcpServers) mcpClientManager.closeAll();
    if (parsed.memoryEnabled !== undefined) {
      void applyMemoryEnabled(config.memoryEnabled ?? true).catch((error) =>
        logger.warn({ error }, "[config] local memory toggle failed"),
      );
    }
    if (parsed.sessionArchiveRetentionDays !== undefined)
      void import("../../modules/agent-runtime/session-archive-retention.js")
        .then(({ runSessionArchiveRetention }) => runSessionArchiveRetention())
        .catch((error) =>
          logger.warn({ error }, "[config] archive retention cleanup failed"),
        );
    logger.info({ updatedBy }, "[config] global config updated");
    return c.json({ config: { ...config, ...memorySettingsView() } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err: message }, "[config] global config update failed");
    return c.json({ error: message }, 500);
  }
});

configRoutes.get("/global/providers", (c) => {
  const providers = listAvailableProviders();
  return c.json({
    providers: providers.map((provider) => ({
      id: provider.id,
      label: provider.label,
      description: provider.description,
      status: provider.status,
      kind: provider.kind,
      caps: provider.caps,
      models: provider.models,
    })),
  });
});

const ccSwitchImportSchema = z
  .object({
    keys: z.array(z.string().trim().min(1).max(256)).min(1).max(64),
    onConflict: z.enum(["skip", "replace", "copy"]).optional(),
    validate: z.boolean().optional(),
  })
  .strict();





configRoutes.get("/providers/cc-switch", async (c) => {
  const source = await readCcSwitchProviders();
  const { candidates, skipped, unsupported } = mapCcSwitchRecords(source.records);
  return c.json({
    available: source.available,
    sourcePath: source.dbPath,
    items: source.available ? buildPreview(getGlobalConfig(), candidates) : [],
    unsupported,
    skipped,
    warnings: [...source.warnings, ...(source.error ? [source.error] : [])],
  });
});








function globalConfigFingerprint(config: GlobalConfig): string {
  return JSON.stringify(config);
}
const STALE_IMPORT_ERROR = "供应商配置在导入期间已被修改，请重新导入。";
class StaleConfigImportError extends Error {
  constructor() { super(STALE_IMPORT_ERROR); }
}
function updateGlobalConfigIfUnchanged(
  snapshot: string,
  patch: UpdateGlobalConfigRequest,
  updatedBy: string,
): GlobalConfig {
  if (globalConfigFingerprint(getGlobalConfig()) !== snapshot)
    throw new StaleConfigImportError();
  return updateGlobalConfig(patch, updatedBy);
}

configRoutes.post("/providers/cc-switch/import", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = ccSwitchImportSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Validation failed", details: parsed.error.flatten() }, 400);
  }

  const updatedBy =
    c.req.header("X-User-Name") ?? c.req.header("X-User-Id") ?? "cc-switch-import";

  try {
    const source = await readCcSwitchProviders();
    if (!source.available) {
      return c.json({ error: source.error ?? "未找到 CC Switch 数据库" }, 400);
    }

    const config = getGlobalConfig();
    const snapshot = globalConfigFingerprint(config);
    const result = await importCcSwitchProviders({
      config,
      records: source.records,
      keys: parsed.data.keys,
      ...(parsed.data.onConflict ? { policy: parsed.data.onConflict } : {}),
      ...(parsed.data.validate === undefined ? {} : { validate: parsed.data.validate }),
    });

    if (result.imported.length === 0) {
      return c.json({
        config,
        imported: [],
        skipped: result.skipped,
        warnings: [...source.warnings, ...result.warnings],
      });
    }

    const next = updateGlobalConfigIfUnchanged(snapshot, result.patch, updatedBy);
    refreshProviderWindowsAfterSave();
    logger.info(
      {
        updatedBy,
        imported: result.imported.map((item) => item.providerId),
        skipped: result.skipped.length,
      },
      "[config] cc-switch providers imported",
    );
    return c.json({
      config: next,
      imported: result.imported,
      skipped: result.skipped,
      warnings: [...source.warnings, ...result.warnings],
    });
  } catch (err) {
    if (err instanceof StaleConfigImportError)
      return c.json({ error: err.message, code: "CONFIG_CHANGED" }, 409);
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err: message }, "[config] cc-switch import failed");
    return c.json({ error: message }, 500);
  }
});



configRoutes.post("/ai-api/validate", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const parsed = aiApiValidateSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        ok: false,
        error: "Validation failed",
        details: parsed.error.flatten(),
      },
      400,
    );
  }

  try {
    const result = await validateAiApi(parsed.data);
    return c.json(result, result.ok ? 200 : 400);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn({ err: message }, "[config] ai api validation failed");
    return c.json({ ok: false, error: message }, 400);
  }
});

configRoutes.post("/ai-api/models/discover", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(
      {
        ok: false,
        models: [],
        source: "api/models",
        error: "Invalid JSON body",
      },
      400,
    );
  }

  const parsed = aiApiModelsDiscoverSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        ok: false,
        models: [],
        source: "api/models",
        error: "Validation failed",
      },
      400,
    );
  }

  try {
    const result = await discoverAiApiModels(parsed.data);
    return c.json(result, result.ok ? 200 : 400);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn({ err: message }, "[config] ai api model discovery failed");
    return c.json(
      { ok: false, models: [], source: "api/models", error: message },
      400,
    );
  }
});

configRoutes.get("/projects/:projectId/config", (c) => {
  const projectId = c.req.param("projectId");
  if (!projectId) return c.json({ error: "Missing projectId" }, 400);

  const config = getProjectConfig(projectId);
  return c.json({ config });
});

configRoutes.put("/projects/:projectId/config", async (c) => {
  const projectId = c.req.param("projectId");
  if (!projectId) return c.json({ error: "Missing projectId" }, 400);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const updatedBy =
    c.req.header("X-User-Name") ?? c.req.header("X-User-Id") ?? "api";

  try {
    const config = upsertProjectConfig(projectId, body as any, updatedBy);
    logger.info({ projectId, updatedBy }, "[config] project config updated");
    return c.json({ config });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(
      { err: message, projectId },
      "[config] project config update failed",
    );
    return c.json({ error: message }, 500);
  }
});

configRoutes.delete("/projects/:projectId/config", (c) => {
  const projectId = c.req.param("projectId");
  if (!projectId) return c.json({ error: "Missing projectId" }, 400);

  const deleted = deleteProjectConfig(projectId);
  return c.json({ deleted });
});

configRoutes.get("/projects/:projectId/config/effective", (c) => {
  const projectId = c.req.param("projectId");
  if (!projectId) return c.json({ error: "Missing projectId" }, 400);

  try {
    const config = getEffectiveConfigForDisplay(projectId);
    return c.json({ config });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(
      { err: message, projectId },
      "[config] effective config failed",
    );
    return c.json({ error: message }, 500);
  }
});



configRoutes.get("/file-openers", async (c) => c.json({ apps: await listFileOpeners() }));

configRoutes.post("/open-file", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (body?.target === "global") {
    body.filePath = getGlobalConfigFilePath();
  }
  if (!body || typeof body.filePath !== "string" || !body.filePath) {
    return c.json({ error: "Missing filePath" }, 400);
  }

  const { filePath, line, location } = body as {
    filePath: string;
    line?: number;
    location?: WorkspaceLocation;
  };
  const editorPath =
    location?.kind === "wsl"
      ? workspaceLocationHostPath({ ...location, path: filePath })
      : filePath;
  if (!existsSync(editorPath)) {
    return c.json({ error: "File not found" }, 404);
  }

  if (body.opener != null && (typeof body.opener !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(body.opener))) {
    return c.json({ error: "Invalid file opener" }, 400);
  }
  if (line != null && (!Number.isSafeInteger(line) || line < 1)) {
    return c.json({ error: "Invalid line number" }, 400);
  }
  const launch = (command: { bin: string; args: string[] }) => new Promise<void>((resolve, reject) => {
    execFile(command.bin, command.args, (error) => error ? reject(error) : resolve());
  });
  try {
    const { command, fallback } = await resolveFileOpener(path.resolve(editorPath), line, body.opener ?? "system");
    try {
      await launch(command);
    } catch (error) {
      if (!body.opener || body.opener === "system" || fallback) throw error;
      const system = await resolveFileOpener(path.resolve(editorPath), undefined, "system");
      await launch(system.command);
      return c.json({ ok: true, fallback: true });
    }
    return c.json({ ok: true, fallback });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not open file";
    logger.error({ err: message, filePath: editorPath, line }, "[config] open-file failed");
    return c.json({ error: message }, 500);
  }
});


function memorySettingsPatchOf(
  patch: UpdateGlobalConfigRequest & {
    memoryProfilesEnabled?: boolean;
    memoryCorrectionsEnabled?: boolean;
    memorySubjectId?: string;
  },
): {
  profilesEnabled?: boolean;
  correctionsEnabled?: boolean;
  subjectId?: string;
} {
  return {
    ...(patch.memoryProfilesEnabled === undefined
      ? {}
      : { profilesEnabled: patch.memoryProfilesEnabled }),
    ...(patch.memoryCorrectionsEnabled === undefined
      ? {}
      : { correctionsEnabled: patch.memoryCorrectionsEnabled }),
    ...(patch.memorySubjectId === undefined
      ? {}
      : { subjectId: patch.memorySubjectId }),
  };
}

function validateGlobalConfigPatch(body: unknown): UpdateGlobalConfigRequest {
  const parsed = globalConfigPatchSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(
      first
        ? `配置参数无效: ${first.path.join(".") || "body"} ${first.message}`
        : "配置参数无效",
    );
  }

  const patch = parsed.data;
  if (patch.terminalShellPath !== undefined)
    validateTerminalShellPath(patch.terminalShellPath);
  if (patch.webSearch) validateWebSearchConfig(patch.webSearch);
  const current = getGlobalConfig();
  const nextProviders = patch.providers ?? current.providers;
  const providerMap = new Map(
    nextProviders.map((provider) => [provider.id, provider]),
  );
  for (const [label, model] of [
    ["输入优化与标题生成 / Input optimization & titles", patch.inputOptimizationModel],
  ] as const) {
    if (!model) continue;
    const separator = model.indexOf("/");
    const providerId = model.slice(0, separator);
    const modelId = model.slice(separator + 1);
    const provider = providerMap.get(providerId);
    if (
      separator <= 0 ||
      !modelId ||
      provider?.kind !== "api" ||
      provider.status === "inactive" ||
      !provider.models.some((model) => model.id === modelId)
    ) {
      throw new Error(
        `${label} 模型必须是已配置的 API Provider / Model / Select a configured API provider/model in Settings.`,
      );
    }
  }

  for (const official of BUILTIN_API_PROVIDER_IDS) {
    if (!providerMap.has(official)) {
      throw new Error(`官方 provider 不可删除: ${official}`);
    }
  }

  for (const provider of nextProviders) {
    if (isApiProviderId(provider.id) && provider.kind !== "api") {
      throw new Error(`${provider.id} 必须是 API provider`);
    }
    if (!isApiProviderId(provider.id)) {
      throw new Error(`不支持的 provider: ${provider.id}`);
    }
  }

  const mergedConnections = {
    ...current.providerConnections,
    ...(patch.providerConnections ?? {}),
  };

  
  const jevProviderId = patch.computerUse?.jev?.providerId;
  if (jevProviderId && !providerMap.has(jevProviderId)) {
    throw new Error(
      `Jev 供应商不存在: ${jevProviderId} / Select a configured provider for Jev.`,
    );
  }

  for (const [providerId, connection] of Object.entries(
    patch.providerConnections ?? {},
  )) {
    if (connection.providerId !== providerId) {
      throw new Error(`${providerId} 的 providerId 必须与连接 key 一致`);
    }
    if (!providerMap.has(providerId)) {
      throw new Error(`provider connection 未匹配 provider: ${providerId}`);
    }
    validateProviderConnection(
      providerId,
      connection,
      current.providerConnections[providerId],
    );
  }

  const defaultApiProviderId =
    patch.defaultApiProviderId ?? current.defaultApiProviderId;
  const defaultApiProvider = providerMap.get(defaultApiProviderId);
  if (!defaultApiProvider) {
    
    if (patch.defaultApiProviderId !== undefined) {
      throw new Error(`默认 API provider 不存在: ${defaultApiProviderId}`);
    }
  } else if (defaultApiProvider.kind !== "api") {
    throw new Error("默认 API provider 必须是 API 类型");
  }

  if (defaultApiProvider) {
    validateProviderConnection(
      defaultApiProviderId,
      mergedConnections[defaultApiProviderId],
      current.providerConnections[defaultApiProviderId],
      false,
    );
  }

  return patch as UpdateGlobalConfigRequest;
}

function validateWebSearchConfig(
  config: NonNullable<UpdateGlobalConfigRequest["webSearch"]>,
): void {
  const { engine, endpoint, auth } = config.local;
  if (engine === "custom" && !endpoint) {
    throw new Error("自定义 Web Search 引擎必须配置 endpoint");
  }
  for (const [label, value] of [
    ["endpoint", endpoint],
    ["authorizationUrl", auth.authorizationUrl],
    ["tokenUrl", auth.tokenUrl],
  ] as const) {
    if (!value) continue;
    const url = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
      throw new Error(`${label} 必须使用 HTTPS（本机 loopback 除外）`);
    }
  }
  if (auth.type === "oauth2") {
    if (!auth.authorizationUrl || !auth.tokenUrl || !auth.clientId) {
      throw new Error(
        "OAuth2 Web Search 必须配置 authorizationUrl、tokenUrl 和 clientId",
      );
    }
  }
}

function validateProviderConnection(
  providerId: string,
  connection: ProviderConnectionInput | undefined,
  current: ProviderConnectionInput | undefined,
  requireApiKey = false,
): void {
  if (!connection) {
    throw new Error(`缺少 ${providerId} 的连接配置`);
  }

  if (connection.baseUrl && !isValidUrl(connection.baseUrl)) {
    throw new Error(`${providerId} 的 base URL 无效`);
  }

  const extra = connection.extra ?? {};
  if (extra.kind && extra.kind !== "api") {
    throw new Error(`${providerId} 的 extra.kind 必须是 api`);
  }

  const format = extra.apiFormat;
  
  if (format !== undefined && !isApiFormat(format)) {
    throw new Error(
      `${providerId} 的 API 协议必须是 openai、openai-responses、anthropic 或 jev`,
    );
  }
  if (isCustomApiProviderId(providerId) && format === undefined) {
    throw new Error(
      `${providerId} 的 API 协议必须是 openai、openai-responses、anthropic 或 jev`,
    );
  }

  if (!connection.baseUrl) {
    throw new Error(`${providerId} 必须配置 base URL`);
  }

  const model = typeof extra.model === "string" ? extra.model.trim() : "";
  if (!model) {
    throw new Error(`${providerId} 必须配置 model`);
  }

  if (extra.defaultReasoningEffort !== undefined) {
    const effort = extra.defaultReasoningEffort;
    if (
      !REASONING_EFFORTS.includes(effort as (typeof REASONING_EFFORTS)[number])
    ) {
      throw new Error(
        `${providerId} 的 defaultReasoningEffort 只能是 low/medium/high/xhigh/max`,
      );
    }
  }
  if (extra.reasoningEfforts !== undefined) {
    if (!Array.isArray(extra.reasoningEfforts)) {
      throw new Error(`${providerId} 的 reasoningEfforts 必须是数组`);
    }
    for (const item of extra.reasoningEfforts) {
      if (
        !REASONING_EFFORTS.includes(item as (typeof REASONING_EFFORTS)[number])
      ) {
        throw new Error(
          `${providerId} 的 reasoningEfforts 只能包含 none/low/medium/high/xhigh/max`,
        );
      }
    }
  }

  const hasApiKey =
    Boolean(connection.apiKey?.trim()) ||
    Boolean(current?.apiKeyMasked?.trim()) ||
    Boolean(current?.apiKey?.trim());
  if (requireApiKey && !hasApiKey) {
    throw new Error(`${providerId} 必须配置 API Key`);
  }
}

type ProviderConnectionInput = {
  providerId: string;
  baseUrl?: string;
  apiKey?: string;
  apiKeyMasked?: string;
  extra?: Record<string, unknown>;
};

function isBuiltinApiProviderId(
  providerId: string,
): providerId is (typeof BUILTIN_API_PROVIDER_IDS)[number] {
  return (BUILTIN_API_PROVIDER_IDS as readonly string[]).includes(providerId);
}

function isCustomApiProviderId(providerId: string): boolean {
  return (
    providerId.startsWith(CUSTOM_API_PROVIDER_PREFIX) &&
    providerId.length > CUSTOM_API_PROVIDER_PREFIX.length
  );
}

function isApiFormat(value: unknown): value is ApiFormat {
  return (
    value === "openai" ||
    value === "openai-responses" ||
    value === "anthropic" ||
    value === "jev"
  );
}

function isApiProviderId(providerId: string): boolean {
  return (
    isBuiltinApiProviderId(providerId) || isCustomApiProviderId(providerId)
  );
}

function isValidUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}


/** Some providers require a larger output budget even for a minimal probe. */
const PROBE_OUTPUT_TOKENS = 16;
/** Anthropic Messages requires a cap; this is the runtime's own default size. */
const PROBE_RETRY_OUTPUT_TOKENS = 8192;

async function tryValidateOnce(
  baseUrl: string,
  format: ApiFormat,
  apiKey: string,
  model: string,
  signal: AbortSignal,
  /** `undefined` asks for a normal-size answer instead of the tiny one. */
  outputTokens: number | undefined,
): Promise<{ ok: boolean; status: number; message?: string; error?: string }> {
  if (format === "jev") {
    const root = normalizeJevBaseUrl(baseUrl);
    const resp = await fetch(`${root}/v1/systemone`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        state: "ping",
        questions: {
          ok: {
            type: "choice",
            instructions: "Is the System One API available?",
            criteria: {
              yes: "The API is available.",
              no: "The API is unavailable.",
            },
          },
        },
      }),
      signal,
    });
    if (resp.ok) {
      return {
        ok: true,
        status: resp.status,
        message: "Jev / TypeSafe System One API 验证成功",
      };
    }
    return {
      ok: false,
      status: resp.status,
      error: await validationError(resp),
    };
  }

  if (format === "anthropic") {
    const resp = await fetch(`${baseUrl}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: outputTokens ?? PROBE_RETRY_OUTPUT_TOKENS,
        messages: [{ role: "user", content: "ping" }],
      }),
      signal,
    });
    if (resp.ok) {
      return {
        ok: true,
        status: resp.status,
        message: "Anthropic-compatible API 验证成功",
      };
    }
    return {
      ok: false,
      status: resp.status,
      error: await validationError(resp),
    };
  }

  if (format === "openai-responses") {
    const resp = await fetch(`${baseUrl}/responses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        input: "ping",
        ...(outputTokens === undefined ? {} : { max_output_tokens: outputTokens }),
      }),
      signal,
    });
    if (resp.ok) {
      return {
        ok: true,
        status: resp.status,
        message: "OpenAI Responses API 验证成功",
      };
    }
    return {
      ok: false,
      status: resp.status,
      error: await validationError(resp),
    };
  }

  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "ping" }],
      ...(outputTokens === undefined ? {} : { max_tokens: outputTokens }),
      stream: false,
    }),
    signal,
  });
  if (resp.ok) {
    return {
      ok: true,
      status: resp.status,
      message: "OpenAI Chat Completions API 验证成功",
    };
  }
  return { ok: false, status: resp.status, error: await validationError(resp) };
}

/** Why a provider could not be reached. A refused `localhost` is an AggregateError with an empty message and only a code. */
function unreachableReason(err: unknown): string {
  const cause = err instanceof Error ? err.cause : undefined;
  const message = cause instanceof Error ? cause.message : "";
  const code = cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
    ? cause.code
    : "";
  return message || code || String(err);
}

async function validateAiApi(
  input: z.infer<typeof aiApiValidateSchema>,
): Promise<{
  ok: boolean;
  message?: string;
  error?: string;
  resolvedBaseUrl?: string;
}> {
  const baseUrl = input.format === "jev"
    ? normalizeJevBaseUrl(input.baseUrl)
    
    : normalizeProviderBaseUrl(input.baseUrl, input.format) ?? input.baseUrl;
  const apiKey = resolveAiApiKey(input.providerId, input.apiKey);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    let result = await tryValidateOnce(
      baseUrl,
      input.format,
      apiKey,
      input.model,
      controller.signal,
      PROBE_OUTPUT_TOKENS,
    );
    // A request the server refused as written says nothing about connectivity,
    // so it is asked once more without the tiny answer.
    if (result.status === 400 || result.status === 422)
      result = await tryValidateOnce(
        baseUrl,
        input.format,
        apiKey,
        input.model,
        controller.signal,
        undefined,
      );
    if (result.ok) return { ok: true, message: result.message };

    if (input.format !== "jev" && result.status === 404 && !baseUrl.endsWith("/v1")) {
      const altUrl = `${baseUrl}/v1`;
      const retry = await tryValidateOnce(
        altUrl,
        input.format,
        apiKey,
        input.model,
        controller.signal,
        PROBE_OUTPUT_TOKENS,
      );
      if (retry.ok)
        return { ok: true, message: retry.message, resolvedBaseUrl: altUrl };
    }

    return { ok: false, error: result.error };
  } catch (err) {
    // The provider status dot shows this text, so name the two transport failures.
    return {
      ok: false,
      error: controller.signal.aborted
        ? "连接超时 (15s)"
        : `无法连接: ${unreachableReason(err)}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}
