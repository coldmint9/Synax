










import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import type { FlowChannel, FlowLiveEvent } from "../../../packages/contracts/flow.js";
import { logger } from "../infrastructure/runtime/logger.js";
import { FlowChannelService } from "../modules/flow/channel-service.js";
import {
  createAgentRuntimeFlowPort,
  type FlowRuntimePort,
  type FlowTerminalSnapshot,
} from "../modules/flow/delivery-adapter.js";
import { FlowDispatcherService, type FlowDispatcherOptions } from "../modules/flow/dispatcher-service.js";
import type { FlowLedger, FlowOrchestrator, FlowSignals } from "../modules/flow/flow-ports.js";
import { FlowSignalBus } from "../modules/flow/flow-signals.js";
import { closeFlowLedger, createFlowLedger } from "../modules/flow/ledger-factory.js";
import { MemoryFlowLedger } from "../modules/flow/memory-ledger.js";
import { FlowMemberDirectoryService } from "../modules/flow/member-directory-service.js";
import { FlowBuiltinMemberService } from "../modules/flow/member-builtin-service.js";
import { createFlowOrchestrator, type FlowOrchestratorHandle } from "../modules/flow/orchestrator.js";
import { listWorkspaceProjects, type WorkspaceProject } from "../modules/project-workspace.js";
import type { FlowRouteWorkspace } from "../modules/flow/router-policy.js";
import { FlowRouterCircuit, GatewayFlowRouterModel, type FlowRouterModel } from "../modules/flow/router-model-adapter.js";
import { GatewayFlowDigestModel, type FlowDigestModel } from "../modules/flow/channel-digest-model-adapter.js";
import { createFlowRoutes } from "../transport/http/flow.js";
import { flowMemberAgentEnabled } from "../../../packages/contracts/flow.js";
import { getGlobalConfigForRuntime } from "../infrastructure/runtime/config/config-store.js";
import { DATA_ROOT } from "../infrastructure/runtime/env.js";
import { readWorkspaceProject, projectWorkspaceRoots, workspaceRootHostPath } from "../modules/project-workspace.js";
import { setFlowAgentToolHandler } from "../modules/agent-runtime/tools/flow-tools.js";
import { terminalUseService } from "./terminal-use.js";
import type { FlowMemberAgentRoutes } from "../transport/http/flow.js";
import { setFlowContextLedger } from "../modules/flow/channel-context-contributor.js";

const signals: FlowSignals = new FlowSignalBus();
let ledger: FlowLedger = new MemoryFlowLedger();
let orchestrator: FlowOrchestrator | null = null;

const liveValues = (channelId: string): FlowLiveEvent[] => orchestrator?.liveValues(channelId) ?? [];let service = new FlowChannelService({ ledger, signals, liveValues, forgetMemberMemory });

const deletedBuiltinMarker = path.join(DATA_ROOT, "flow", "builtin-assistant-deleted");
const builtinMember = new FlowBuiltinMemberService({
  channels: () => service,
  workspaceProjectId: builtinWorkspaceProjectId,
  deletion: {
    async recorded() {
      try {
        await stat(deletedBuiltinMarker);
        return true;
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
        throw error;
      }
    },
    async record() { await mkdir(deletedBuiltinMarker, { recursive: true }); },
  },
});

const directory = new FlowMemberDirectoryService({ channels: () => service, builtin: builtinMember });


export function flowSignals(): FlowSignals {
  return signals;
}







function flowRuntimeWithTerminals(): FlowRuntimePort {
  return {
    ...createAgentRuntimeFlowPort({
      async stopSwarmRun(sessionId, runId) {
        const { getSuperCodingService } = await import("./super-coding.js");
        const stopped = await getSuperCodingService().stop({ sessionId, runId });
        if (!stopped.ok) throw new Error(stopped.message ?? "Swarm stop failed.");
      },
    }),
    async readTerminals(sessionId, projectId) {
      const views = await terminalUseService.ownedBy(projectId, sessionId);
      return views.map(
        (view): FlowTerminalSnapshot => ({
          sessionId: view.sessionId,
          terminalId: view.terminalId,
          title: view.title,
          subtitle: view.subtitle,
          transport: view.transport,
          state: view.state,
          leaseOwner: view.leaseOwner,
          ...(view.lastCommand ? { lastCommand: view.lastCommand } : {}),
          ...(view.pendingPrompt ? { pendingKind: "prompt" as const } : {}),
        }),
      );
    },
  };
}

export function flowLedger(): FlowLedger {
  return ledger;
}

export function flowChannelService(): FlowChannelService {
  return service;
}





export function setFlowLedger(next: FlowLedger): void {
  ledger = next;
  setFlowContextLedger(next);
  service.dispose();
  service = new FlowChannelService({ ledger, signals, liveValues, forgetMemberMemory });
}





async function forgetMemberMemory(channelId: string, agentId: string): Promise<void> {
  const members = running?.orchestrator.members;
  if (!members) return;
  await members.sessions.forget(channelId, agentId);
}


export function setFlowOrchestrator(next: FlowOrchestrator | null): void {
  orchestrator = next;
}

export const flowRoutes = createFlowRoutes({
  service: () => service,
  signals: () => signals,
  orchestrator: () => orchestrator,
  directory: () => directory,
  memberAgent: () => memberAgentRoutes,
});



function memberAgentSwitch(): boolean {
  try {
    return flowMemberAgentEnabled(getGlobalConfigForRuntime().flow);
  } catch {
    return false;
  }
}


function workspaceDirOf(projectId: string | undefined): string | null {
  if (!projectId) return null;
  const project = readWorkspaceProject(projectId);
  if (!project) return null;
  const root = projectWorkspaceRoots(project).find((r) => r.status === "available");
  return root ? workspaceRootHostPath(root) : null;
}

function workspaceNameOf(projectId: string): string {
  const project = readWorkspaceProject(projectId);
  return project?.name ?? project?.primaryName ?? projectId;
}





function builtinWorkspaceProjectId(): string | null {
  const project = listWorkspaceProjects().find(
    (candidate) =>
      typeof candidate.id === "string" && candidate.id !== "" && projectWorkspaceRoots(candidate).some((root) => root.status === "available"),
  );
  return project?.id ?? null;
}

let memberAgentRoutes: FlowMemberAgentRoutes | null = null;




export interface FlowRuntimeOptions {
  
  ledger?: FlowLedger;
  
  runtime?: FlowRuntimePort;
  
  routerModel?: FlowRouterModel;
  
  digestModel?: FlowDigestModel | null;
  
  listChannels?: () => Promise<FlowChannel[]>;
  dispatcher?: FlowDispatcherOptions;
  reconcileIntervalMs?: number;
}

export interface FlowRuntimeState {
  running: boolean;
  
  error?: string;
}

interface RunningFlow {
  orchestrator: FlowOrchestratorHandle;
  circuit: FlowRouterCircuit;
  ownsLedger: boolean;
}

let starting: Promise<FlowRuntimeState> | undefined;
let running: RunningFlow | undefined;
let preparing: Promise<void> | undefined;
let preparedLedger: FlowLedger | undefined;






export function prepareFlowLedger(): Promise<void> {
  if (preparedLedger) return Promise.resolve();
  preparing ??= createFlowLedger()
    .then((next) => {
      preparedLedger = next;
      setFlowLedger(next);
    })
    .catch((error: unknown) => {
      logger.error({ error, reason: errorText(error) }, "[flow] durable ledger unavailable; using the in-memory ledger");
    })
    .finally(() => { preparing = undefined; });
  return preparing;
}


async function workspaceChannels(): Promise<FlowChannel[]> {
  return ledger.listChannels();
}







async function routingWorkspaces(): Promise<FlowRouteWorkspace[]> {
  return listWorkspaceProjects()
    .filter((project) => typeof project.id === "string" && project.id !== "")
    .map((project) => ({
      id: project.id,
      name: project.name ?? project.primaryName ?? project.id,
      repos: workspaceRepoNames(project),
    }));
}

function workspaceRepoNames(project: WorkspaceProject): string[] {
  const names = [
    project.source?.localPath ?? project.source?.path,
    ...(project.references ?? []).map((reference) => reference.name ?? reference.localPath),
  ]
    .map((value) => (value ? path.basename(value) : ""))
    .filter(Boolean);
  return [...new Set(names)];
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function boot(options: FlowRuntimeOptions): Promise<FlowRuntimeState> {
  let handle: FlowOrchestratorHandle | undefined;
  let circuit: FlowRouterCircuit | undefined;
  try {
    let next: FlowLedger;
    if (options.ledger) {
      next = options.ledger;
      if (ledger !== next) setFlowLedger(next);
    } else {
      await preparing;
      if (!preparedLedger) {
        preparedLedger = await createFlowLedger();
        setFlowLedger(preparedLedger);
      }
      next = preparedLedger;
    }
    const listChannels = options.listChannels ?? workspaceChannels;
    const breaker = new FlowRouterCircuit(options.routerModel ?? new GatewayFlowRouterModel());
    circuit = breaker;
    handle = createFlowOrchestrator({
      ledger: next,
      signals,
      listChannels,
      memberAgent: memberAgentSwitch,
      directory,
      background: async () => (await import("./flow-background.js")).getFlowBackground(),
      workspaceDir: (projectId) => workspaceDirOf(projectId),
      workspaceName: workspaceNameOf,
      
      digestModel: options.digestModel !== undefined ? options.digestModel : options.routerModel ? null : new GatewayFlowDigestModel(),
      ...(options.runtime ? { runtime: options.runtime } : { runtime: flowRuntimeWithTerminals() }),
      ...(options.reconcileIntervalMs !== undefined ? { reconcileIntervalMs: options.reconcileIntervalMs } : {}),
      onError: (scope, error) => logger.warn({ scope, error }, "[flow] orchestration error"),
      dispatcher: ({ routingIndex, applier, members }) =>
        new FlowDispatcherService({
          ledger: next,
          signals,
          routingIndex,
          applier,
          router: breaker,
          listChannels,
          listWorkspaces: routingWorkspaces,
          memberAgent: memberAgentSwitch,
          ...(members ? { memberRoster: (channelId: string) => members.roster(channelId) } : {}),
          ...(options.dispatcher ? { options: options.dispatcher } : {}),
          onError: (channelId, error) => logger.warn({ channelId, error }, "[flow] dispatcher error"),
        }),
    });
    await handle.start();
    setFlowOrchestrator(handle);
    const members = handle.members;
    if (members) {
      memberAgentRoutes = {
        workspaceDir: workspaceDirOf,
        setScheduleEnabled: (id, source, key, enabled) => members.setScheduleEnabled(id, source, key, enabled),
        board: (channelId, agentId) => members.board(channelId, agentId),
        handleTool: async (request) => {
          if (!handle!.memberAgentOn()) throw Object.assign(new Error("成员智能体未开启。"), { code: "UNAVAILABLE" });
          return members.handleTool(request);
        },
      };
      
      setFlowAgentToolHandler(async (request) => {
        try {
          return { ok: true, result: await memberAgentRoutes!.handleTool(request) };
        } catch (error) {
          return { ok: false, code: String((error as { code?: unknown }).code ?? "FAILED"), error: errorText(error) };
        }
      });
    }
    running = { orchestrator: handle, circuit: breaker, ownsLedger: !options.ledger };
    logger.info({}, "[flow] runtime started");
    return { running: true };
  } catch (error) {
    
    setFlowOrchestrator(null);
    await handle?.stop().catch(() => undefined);
    circuit?.dispose();
    logger.error({ error, reason: errorText(error) }, "[flow] runtime failed to start; Flow runs without orchestration");
    return { running: false, error: errorText(error) };
  }
}






export function startFlowRuntime(options: FlowRuntimeOptions = {}): Promise<FlowRuntimeState> {
  if (running) return Promise.resolve({ running: true });
  starting ??= boot(options).finally(() => { starting = undefined; });
  return starting;
}


export async function stopFlowRuntime(): Promise<void> {
  await starting?.catch(() => undefined);
  const current = running;
  running = undefined;
  if (!current) return;
  setFlowOrchestrator(null);
  memberAgentRoutes = null;
  setFlowAgentToolHandler(null);
  try {
    await current.orchestrator.stop();
  } catch (error) {
    logger.warn({ error }, "[flow] runtime stop failed");
  }
  current.circuit.dispose();
  if (current.ownsLedger) {
    closeFlowLedger();
    preparedLedger = undefined;
  }
}

