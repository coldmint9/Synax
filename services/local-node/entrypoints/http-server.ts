import { ObservationTransport, OBSERVATION_SOCKET_PATH } from "../modules/realtime/observation-transport.js";
import { ensureGitMrProfileRegistered } from '../modules/agent-runtime/git/profile.js';
import { ensureAgentRuntimeToolsRegistered } from '../composition/agent-runtime-tools.js';
import { ensureMemoryRegistered } from '../composition/memory.js';
import { registerSkillPromotion } from '../composition/skill-promotion.js';
import { registerSkillLearning } from '../composition/skill-learning.js';
import { attachTerminalSockets } from "../infrastructure/terminals/terminal-socket.js";
import { terminalRoutes } from "../transport/http/terminals.js";
import { terminalManager } from "../infrastructure/terminals/terminal-manager.js";
import { runtimeAssetRoutes } from "../transport/http/runtime-assets.js";
import { sweepAssets } from "../modules/agent-runtime/media-assets.js";
import type { Server } from "node:http";
import { stopHostProcesses } from "../modules/agent-runtime/process-ownership.js";
import { randomBytes, randomUUID } from "node:crypto";
import { businessStore } from "../infrastructure/persistence/business-store.js";
import { runtimeClient } from "../infrastructure/runtime/ipc/sidecar-connection.js";
import {
  crossStorageUpgradeBarrier,
  readStorageUpgradeStatus,
} from "../modules/agent-runtime/sidecar/storage-upgrade.js";
import { warmupRuntimeCatalog } from "../infrastructure/llm-runtime/catalog.js";
import { codeWorkerPool } from "../modules/agent-runtime/code-mode/worker-pool.js";
import {
  recoverRuntimeSession,
  needsRuntimeRecovery,
} from "../modules/agent-runtime/runtime-recovery.js";
import { SessionRecovery, installSessionRecovery, stopSessionRecovery } from '../modules/agent-runtime/session-recovery.js';
import { backgroundTaskSupervisor } from "../modules/agent-runtime/background-task-supervisor.js";
import { startSessionAutoResume, stopSessionAutoResume } from '../modules/agent-runtime/auto-resume/index.js';
import { runCoordinator } from "../modules/agent-runtime/run-coordinator.js";
import { stopSessionEngineWatch } from "../modules/agent-runtime/session-engine-lifecycle.js";
import path from "node:path";
import { installRuntimeAccess } from "../transport/http/middleware/runtime-access.js";
import { startInteractionRecovery } from "../modules/agent-runtime/agent-stream-proxy.js";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { localAgentNode } from "../composition/agent-node.js";
import { API_SESSION_LOG_FILE, logger as pinoLogger } from "../infrastructure/runtime/logger.js";
import { requestLogLevel } from "../transport/http/request-log-policy.js";
import { flushDiagnosticLogs } from "../infrastructure/runtime/buffered-log-writer.js";
import { PORT, DATA_ROOT } from "../infrastructure/runtime/env.js";
import {
  HOST_ORIGIN_ENV,
  publishHostOrigin,
} from "../infrastructure/runtime/host-origin.js";
import { bootstrapDataRoot } from "../infrastructure/runtime/data-root.js";
import { startBuiltinMcpPrefetch } from "../infrastructure/runtime/config/builtin-mcp-prefetch.js";
import { builtinPrefetchState } from "../infrastructure/runtime/config/builtin-mcp-prefetch-state.js";
import { SERENA_MCP_ID } from "../infrastructure/runtime/config/builtin-mcp-servers.js";
import { stopBuiltinWarmup } from "../infrastructure/mcp/builtin-mcp-warm.js";
import { SharedSerena } from "../infrastructure/mcp/shared-serena.js";
import { SHARED_SERENA_TOKEN_ENV } from "../infrastructure/mcp/shared-serena-endpoint.js";
import { createSharedSerenaRoutes } from "../transport/http/shared-serena.js";
import { spawnManagedProcess } from "../modules/agent-runtime/managed-process.js";
import { v2MigrationService } from "../infrastructure/runtime/v2-migration/index.js";
import { dataMigrationRoutes } from "../transport/http/data-migration.js";
import { healthRoutes } from "../transport/http/health.js";
import { terminalUseRoutes } from '../composition/terminal-use.js';
import { flowRoutes, prepareFlowLedger, startFlowRuntime, stopFlowRuntime } from '../composition/flow.js';


const FLOW_LEDGER_BUDGET_MS = 3_000;
import { projectRoutes, reloadProjectsFromDisk } from "../transport/http/projects.js";
import { workspaceSearchRoutes } from "../transport/http/workspace-search.js";
import { skipsBusinessRefresh } from "../transport/http/business-refresh-policy.js";
import { apiBodyLimit } from "../transport/http/request-body-policy.js";
import { memoryRoutes } from "../transport/http/memory.js";
import { configRoutes } from "../transport/http/config.js";
import { mcpRoutes } from "../transport/http/mcp.js";
import { llmRoutes } from "../transport/http/llm.js";
import { agentRuntimeRoutes, gatewayToolExecuteRoutes } from "../transport/http/agent-runtime/index.js";
import { extensionRoutes } from "../transport/http/extensions.js";
import { skillsRoutes, skillSourcesRoutes } from "../transport/http/skills.js";
import { logRoutes } from "../transport/http/logs.js";
import { notificationRoutes } from "../transport/http/notifications.js";
import { projectSettingsRoutes } from "../transport/http/project-settings.js";
import { fsRoutes } from "../transport/http/fs.js";
import { wslRoutes } from "../transport/http/wsl.js";
import { webSearchOAuthRoutes } from "../transport/http/web-search-oauth.js";
import { agentRuntimeStore } from "../modules/agent-runtime/session-store.js";
import { recoverMediaJobs } from "../modules/media/jobs.js";
import {
  ensureSynaxAgentRegistered,
  ensureLegacyGoalProfileRegistered,
} from "../modules/agent-runtime/synax/index.js";
import {
  ensureSessionTitleGenerated,
  needsGeneratedSessionTitle,
  registerSessionTitleHooks,
} from "../modules/agent-runtime/session-title-service.js";
import { startPermissionTimeoutSweeper, stopPermissionTimeoutSweeper } from "../modules/agent-runtime/permission-timeout-sweeper.js";
import { startAnalyticsBackfill, stopAnalyticsBackfill } from "../modules/agent-runtime/analytics-service.js";
import { registerAnalyticsRetention } from "../modules/agent-runtime/analytics-retention.js";
import { startSessionArchiveRetention } from "../modules/agent-runtime/session-archive-retention.js";
import { closeAllBrowserSessions } from "../modules/agent-runtime/tools/browser/browser-manager.js";
import {
  getRuntimeCuaConnection,
  setRuntimeCuaConnection,
} from "../infrastructure/mcp/runtime-cua-config.js";
import { mcpClientManager } from "../infrastructure/mcp/mcp-client-manager.js";
import { startRustRuntimeSidecar, stopRustRuntimeSidecar, type RustRuntimeSidecarHandle } from "../infrastructure/runtime/rust-sidecar.js";
import { workspaceIndexService } from "../modules/workspace-index-service.js";
import {
  onParentMessage,
  parentChannelAvailable,
} from "../infrastructure/runtime/parent-channel.js";
import {
  SESSION_NOTIFICATION_SETTINGS_MESSAGE,
  sessionNotificationObserver,
} from "../modules/agent-runtime/session-notification-observer.js";
import { runtimeActivityObserver } from "../modules/agent-runtime/runtime-activity-observer.js";
import { installFatalCrashHandlers } from "../infrastructure/runtime/fatal-crash-log.js";


installFatalCrashHandlers({ drain: flushDiagnosticLogs });

export const app = new Hono();
const observations = new ObservationTransport(request => app.fetch(request));
const sharedSerena = new SharedSerena({ launch: spawnManagedProcess });
const serenaToken = randomBytes(32).toString("hex");
process.env[SHARED_SERENA_TOKEN_ENV] = serenaToken;
app.route("/", createSharedSerenaRoutes(sharedSerena, serenaToken));


installRuntimeAccess(app, {
  dataRoot: DATA_ROOT,
  webOrigins: [
    `http://localhost:${process.env.WEB_PORT ?? "5173"}`,
    `http://127.0.0.1:${process.env.WEB_PORT ?? "5173"}`,
    `https://localhost:${process.env.WEB_PORT ?? "5173"}`,
    `https://127.0.0.1:${process.env.WEB_PORT ?? "5173"}`,
  ],
  trustedHosts: process.env.SYNAX_TRUSTED_HOSTS?.split(",")
    .map((value) => value.trim())
    .filter(Boolean),
});

app.get("/api/agent-node", (c) => c.json({
  nodeId: localAgentNode.identity.nodeId,
  kind: localAgentNode.identity.kind,
  protocolVersion: localAgentNode.identity.protocolVersion,
}));
app.use('/api/*', apiBodyLimit());


app.use('/api/*', async (c, next) => {
  
  if (skipsBusinessRefresh(c.req.path)) return next();
  await businessStore.refresh();
  await next();
  await businessStore.flush();
});


app.use("*", async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  const status = c.res.status;
  pinoLogger[requestLogLevel(status, ms)](
    { method: c.req.method, path: c.req.path, status, ms },
    "request",
  );
});


app.route("/api/realtime", observations.routes);
app.route("/api/projects", projectRoutes);
app.route("/api/projects", workspaceSearchRoutes);
app.route("/api/projects", projectSettingsRoutes);
app.route("/api/projects", extensionRoutes);
app.route("/api/memory", memoryRoutes);
app.route("/api/config", configRoutes);
app.route("/api/mcp", mcpRoutes);
app.route("/api/llm", llmRoutes);
app.route("/api/agent-runtime/assets", runtimeAssetRoutes);
app.route("/api/agent-runtime", agentRuntimeRoutes);

app.route("/", gatewayToolExecuteRoutes);
app.route("/api/skills", skillsRoutes);
app.route("/api/skill-sources", skillSourcesRoutes);
app.route("/api/notifications", notificationRoutes);
app.route("/api/flow", flowRoutes);
app.route("/api/logs", logRoutes);
app.route("/api/health", healthRoutes);
app.route("/api/data-migration", dataMigrationRoutes);
app.route("/api/fs", fsRoutes);
app.route("/api/terminals", terminalRoutes);

app.route("/api/terminal-use", terminalUseRoutes);
app.route("/api/wsl", wslRoutes);

app.route("/oauth/web-search", webSearchOAuthRoutes);


function acceptParentMessage(message: unknown): void {
  if (!message || typeof message !== 'object') return;
  const type = (message as { type?: unknown }).type;
  if (type === SESSION_NOTIFICATION_SETTINGS_MESSAGE) {
    const settings = message as { desktop?: unknown; locale?: unknown };
    sessionNotificationObserver.configure({
      desktop: typeof settings.desktop === 'boolean' ? settings.desktop : undefined,
      locale: settings.locale === 'zh' || settings.locale === 'en' ? settings.locale : undefined,
    });
    return;
  }
  if (type !== 'synax:cua-connection') return;
  try {
    const changed = setRuntimeCuaConnection((message as { connection?: unknown }).connection ?? null);
    if (!changed) return;
    
    pinoLogger.info(
      { generation: getRuntimeCuaConnection()?.generation ?? null },
      "[cua] parent connection accepted",
    );
    mcpClientManager.closeCua();
  } catch (error) {
    pinoLogger.warn({ error: error instanceof Error ? error.message : String(error) }, '[cua] rejected parent connection');
  }
}
onParentMessage(acceptParentMessage);


const runtimeHost = { hostId: randomUUID() };
process.env.SYNAX_RUNTIME_HOST_ID = runtimeHost.hostId;
process.env.SYNAX_RUNTIME_DATA_ROOT = path.resolve(DATA_ROOT);
process.env.SYNAX_RUNTIME_SIDECAR_SUPERVISOR ??= '1';
process.env.SYNAX_RUNTIME_SIDECAR_STREAM ??= 'authoritative';
if (process.env.NODE_ENV !== 'test') process.env.SYNAX_AGENT_LOOP_ENGINE ??= 'rust';

ensureGitMrProfileRegistered();
ensureAgentRuntimeToolsRegistered();
ensureSynaxAgentRegistered();
ensureLegacyGoalProfileRegistered();
registerSessionTitleHooks();

let httpServer: Server | undefined;


const SESSION_RECOVERY_DELAY_MS = 10_000;
let closeTerminalSockets: (() => void) | undefined;
let closeObservationSockets: (() => void) | undefined;
let shuttingDown = false;
let rustRuntimeSidecar: RustRuntimeSidecarHandle | null = null;

let stopSessionArchiveRetention = () => {};
let stopAnalyticsRetention = () => {};
let stopInteractionRecovery: () => Promise<void> = async () => {};
const startupLifetime = new AbortController();
let sessionRecovery: SessionRecovery;
async function startupPhase<T>(phase: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  pinoLogger.info({ event: 'runtime.startup_phase', phase, state: 'starting' }, 'Runtime startup phase');
  const result = await work();
  pinoLogger.info({ event: 'runtime.startup_phase', phase, state: 'completed', durationMs: Math.round(performance.now() - started) }, 'Runtime startup phase');
  return result;
}
function configureSessionRecovery(includeCurrentHost = false): SessionRecovery {
  const recovery = new SessionRecovery(async sessionId => {
    const outcome = await recoverRuntimeSession(runtimeHost.hostId, sessionId, includeCurrentHost);
    return outcome.projected;
  });
  sessionRecovery = recovery;
  installSessionRecovery(recovery);
  return recovery;
}

async function loadSessionsInBackground(recovery: SessionRecovery): Promise<void> {
  await startupPhase('session_index', () => agentRuntimeStore.hydrateSessions(startupLifetime.signal));
  if (shuttingDown || sessionRecovery !== recovery) return;
  
  await new Promise((resolve) => setTimeout(resolve, SESSION_RECOVERY_DELAY_MS));
  if (shuttingDown || sessionRecovery !== recovery) return;
  
  await startupPhase('session_recovery', () => recovery.warm(
    agentRuntimeStore.listSessions({ limit: Infinity, includePreparing: true }).filter(needsRuntimeRecovery).map(session => session.id),
    (sessionId, error) => {
      pinoLogger.error({ event: 'runtime.session_recovery_failed', sessionId, error }, 'Session recovery failed; other sessions remain available');
    },
  ));
  if (shuttingDown || sessionRecovery !== recovery) return;
  await startupPhase('session_titles', async () => {
    let scheduled = 0;
    for (const session of agentRuntimeStore.listSessions({ limit: Infinity })) {
      if (needsGeneratedSessionTitle(session)) {
        ensureSessionTitleGenerated(session.id);
        scheduled += 1;
      }
    }
    pinoLogger.info({ event: 'runtime.session_titles', scheduled }, 'Session title backfill scheduled');
  });
  await startupPhase('session_retention', async () => {
    stopSessionArchiveRetention = startSessionArchiveRetention();
  });
}

function backgroundSessions(recovery: SessionRecovery): void {
  void loadSessionsInBackground(recovery).catch(error => {
    if (!shuttingDown) pinoLogger.error({ error }, 'Background session loading failed');
  });
}
async function startRuntime(): Promise<void> {
  
  await startupPhase('data_root', async () => {
    
    try {
      const migration = await v2MigrationService().status();
      if (migration.state === 'pending' || migration.state === 'failed') {
        
        process.env.SYNAX_IMPORT_V2 = '0';
        pinoLogger.info({
          event: 'storage.v2_migration_required',
          from: migration.from,
          to: migration.to,
          resumed: migration.resumed,
          fresh: migration.fresh,
        }, 'v2 data awaits migration into v3');
      }
    } catch (error) {
      pinoLogger.warn({ error }, 'v2 migration status unavailable');
    }
    try {
      const boot = await bootstrapDataRoot({ dataRoot: DATA_ROOT });
      pinoLogger.info({
        event: 'storage.data_root',
        dataRoot: boot.dataRoot,
        v2Root: boot.v2Root,
        created: boot.created.length,
        warnings: boot.warnings,
      }, 'Data root ready');
    } catch (error) {
      pinoLogger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'Data root bootstrap failed',
      );
    }
    
    v2MigrationService().subscribe((snapshot) => {
      if (snapshot.state !== 'done') return;
      try {
        const count = reloadProjectsFromDisk();
        pinoLogger.info({
          event: 'storage.v2_migration_workspaces_reloaded',
          workspaces: count,
        }, 'Workspace registry reloaded after migration');
      } catch (error) {
        pinoLogger.warn({ error }, 'Workspace registry reload failed');
      }
    });
  });
  warmupRuntimeCatalog();
  
  
  startBuiltinMcpPrefetch();
  await ensureMemoryRegistered();
  registerSkillPromotion();
  registerSkillLearning();
  process.env.SYNAX_RUNTIME_SIDECAR_SUPERVISOR ??= '1';
  process.env.SYNAX_RUNTIME_SIDECAR_STREAM ??= 'authoritative';
  if (process.env.NODE_ENV !== 'test') process.env.SYNAX_AGENT_LOOP_ENGINE ??= 'rust';
  const recovery = configureSessionRecovery();
  
  if (parentChannelAvailable()) {
    sessionNotificationObserver.start();
    runtimeActivityObserver.start();
  }
  rustRuntimeSidecar = await startupPhase('rust_runtime', () => startRustRuntimeSidecar(async () => {
    await stopSessionRecovery();
    if (!shuttingDown) backgroundSessions(configureSessionRecovery(true));
  }, { gatewayRoutes: gatewayToolExecuteRoutes }));
  if (shuttingDown) { await stopRustRuntimeSidecar(rustRuntimeSidecar); return; }
  
  const storageBarrier = await startupPhase('storage_upgrade', () =>
    crossStorageUpgradeBarrier({
      startServer,
      readStatus: () => readStorageUpgradeStatus(runtimeClient()),
      refreshBusinessStore: () => businessStore.refresh(),
      signal: startupLifetime.signal,
    }));
  if (storageBarrier.phase === 'cancelled' || shuttingDown) return;
  if (storageBarrier.phase === 'imported') {
    
    
    const converted = storageBarrier.status.total;
    pinoLogger.info({
      event: converted > 0 ? 'storage.import_complete' : 'storage.ready_after_wait',
      done: storageBarrier.status.done,
      total: storageBarrier.status.total,
      failed: storageBarrier.status.failed,
    }, converted > 0 ? 'v2 sessions imported into v3' : 'session store became ready');
  } else if (storageBarrier.phase === 'stalled') {
    
    pinoLogger.error({
      event: 'storage.import_stalled',
      reason: storageBarrier.reason,
      last: storageBarrier.last,
      error: storageBarrier.error,
    }, 'v2 import still incomplete; metadata will hydrate on first use');
  }
  
  await startupPhase('flow_ledger', () =>
    Promise.race([prepareFlowLedger(), new Promise<void>((resolve) => setTimeout(resolve, FLOW_LEDGER_BUDGET_MS))]));
  if (shuttingDown) return;
  
  const mediaJobs = recoverMediaJobs();
  if (mediaJobs > 0) pinoLogger.info({ count: mediaJobs }, "recovered media generation jobs");
  await startServer();
  void warmSharedSerena();
  backgroundSessions(recovery);
  
  backgroundTaskSupervisor.start();
  startSessionAutoResume();
  
  void startFlowRuntime().catch(error => {
    pinoLogger.warn({ error }, 'Flow runtime failed to start');
  });
  
  void workspaceIndexService.start();
  void sweepAssets().catch(error => pinoLogger.warn({error}, "Media cleanup failed"));
  startPermissionTimeoutSweeper();
  startAnalyticsBackfill();
  stopAnalyticsRetention = registerAnalyticsRetention();
  stopInteractionRecovery = startInteractionRecovery();
}

function startServer(): Promise<void> {
  
  if (httpServer) return Promise.resolve();
  return new Promise((resolve, reject) => {
  httpServer = serve(
    {
      fetch: app.fetch,
      port: PORT,
      hostname: "127.0.0.1",
    },
    (address) => {
      const origin = `http://127.0.0.1:${address.port}`;
      process.env[HOST_ORIGIN_ENV] = origin;
      
      
      try {
        publishHostOrigin(origin, DATA_ROOT);
      } catch (error) {
        pinoLogger.warn({ error }, 'Could not publish the host origin');
      }
      pinoLogger.info(
        { logFile: API_SESSION_LOG_FILE },
        `Server listening on http://localhost:${address.port}`,
      );
      if (process.env.SYNAX_DESKTOP_SIDECAR === "1") {
        process.stdout.write(`SYNAX_DESKTOP_READY:${address.port}\n`);
      }
      resolve();
    },
  ) as Server;
  httpServer.once('error', reject);
  closeTerminalSockets = attachTerminalSockets(httpServer);
  closeObservationSockets = observations.attach(httpServer);
  httpServer.on("upgrade", (request, socket) => {
    try {
      const pathname = new URL(request.url ?? "", "http://localhost").pathname;
      if (pathname !== OBSERVATION_SOCKET_PATH && pathname !== "/api/terminals/socket") socket.destroy();
    } catch { socket.destroy(); }
  });
  });
}


async function warmSharedSerena(): Promise<void> {
  if (process.env.SYNAX_MCP_WARM === "0" || process.env.NODE_ENV === "test") return;
  for (let attempt = 0; attempt < 300 && !shuttingDown && process.env.SYNAX_MCP_PREFETCH !== "0"; attempt += 1) {
    const prefetch = builtinPrefetchState(SERENA_MCP_ID);
    if (prefetch?.status === "ready") break;
    if (prefetch?.status === "failed") return;
    await new Promise<void>((resolve) => setTimeout(resolve, 2_000).unref?.());
  }
  if (shuttingDown) return;
  try {
    await sharedSerena.warm();
  } catch (error) {
    pinoLogger.warn({ error }, "[mcp] serena warm-up skipped");
  }
}

async function shutdownRuntime(): Promise<void> {
  stopSessionArchiveRetention();
  stopAnalyticsRetention();
  if (shuttingDown) return;
  shuttingDown = true;
  const warmupStopped = stopBuiltinWarmup().catch((error) => {
    pinoLogger.error({ error }, "serena warm process shutdown unconfirmed");
    return false;
  });
  sessionNotificationObserver.stop();
  runtimeActivityObserver.stop();
  const maintenanceStopped = Promise.all([stopPermissionTimeoutSweeper(), stopAnalyticsBackfill(), stopInteractionRecovery(), stopFlowRuntime()]);
  startupLifetime.abort();
  closeObservationSockets?.();
  closeTerminalSockets?.();
  httpServer?.closeAllConnections();
  httpServer?.close();
  await stopSessionRecovery();
  await maintenanceStopped;
  
  await backgroundTaskSupervisor.stop();
  await stopSessionAutoResume();
  let failed = (await warmupStopped) === false;
  for (const id of runCoordinator.activeSessionIds()) {
    try {
      await runCoordinator.interrupt(id, "Runtime host is shutting down.");
    } catch (error) {
      failed = true;
      pinoLogger.error({ id, error }, "runtime shutdown unconfirmed");
    }
  }
  stopSessionEngineWatch();
  try {
    await terminalManager.shutdown();
  } catch (error) {
    failed = true;
    pinoLogger.error({ error }, "terminal shutdown unconfirmed");
  }
  await codeWorkerPool.close();
  const unresolved = await stopHostProcesses(runtimeHost.hostId);
  if (unresolved.length) {
    failed = true;
    pinoLogger.error(
      { count: unresolved.length },
      "owned processes require recovery",
    );
  }
  await closeAllBrowserSessions("Runtime host is shutting down.");
  mcpClientManager.closeAll();
  
  await agentRuntimeStore.flush();
  await businessStore.flush();
  await stopRustRuntimeSidecar(rustRuntimeSidecar);
  rustRuntimeSidecar = null;
  await flushDiagnosticLogs();
  process.exit(failed ? 1 : 0);
}
process.on("SIGINT", () => {
  void shutdownRuntime().catch((error) => {
    pinoLogger.error({ error }, "runtime shutdown failed");
    process.exit(1);
  });
});
process.on("SIGTERM", () => {
  void shutdownRuntime().catch((error) => {
    pinoLogger.error({ error }, "runtime shutdown failed");
    process.exit(1);
  });
});


setInterval(() => {
  void sweepAssets().catch((error) =>
    pinoLogger.warn({ error }, "Media cleanup failed"),
  );
}, 3_600_000).unref();


void startRuntime().catch((error) => {
  pinoLogger.error({ error }, "runtime startup failed");
  
  
  if (!httpServer?.listening) {
    void flushDiagnosticLogs().finally(() => process.exit(1));
    return;
  }
  process.exitCode = 1;
});
