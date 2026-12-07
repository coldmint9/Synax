import { BROWSER_TOOLS, browserToolId } from "../../../mcp/browser/browser-manifest.js";
import { synaxDeployment, type SynaxDeployment } from "../../infrastructure/runtime/env.js";

import {
  gatewayCallbackUrlFromEnv,
  gatewayToolAllowlistFromEnv,
} from "../../../tool-host/providers/gateway/gateway-config.js";
import {
  isDiscoverableHostToolName,
  staticHostToolNames,
} from "../../../tool-host/static-catalog.js";
import { toModelToolName } from "./loop-ai-tools.js";
import { conversationMergeWorkerProfile } from "./conversation-git/worker-profile.js";


export type ToolPlacement = "kernel" | "host" | "authority" | "client";


export type ToolCapability = "workspace" | "login" | "device";

export type ToolDeployment = SynaxDeployment;


export interface DeploymentCapabilities {
  localClient: boolean;
  delegatedToken: boolean;
  
  gatewayCallback: boolean;
  
  gatewayTools: ReadonlySet<string>;
}

export interface ToolPlacementSpec {
  readonly placement: ToolPlacement;
  readonly capabilities: readonly ToolCapability[];
  






  readonly idleTimeoutMs?: number;
}


export type ToolRoute = "native" | "rpc" | "gateway" | "excluded";

const kernel = (): ToolPlacementSpec => ({ placement: "kernel", capabilities: ["workspace"] });
const host = (): ToolPlacementSpec => ({ placement: "host", capabilities: [] });
const authority = (...capabilities: ToolCapability[]): ToolPlacementSpec => ({ placement: "authority", capabilities });


export const TOOL_PLACEMENTS: Readonly<Record<string, ToolPlacementSpec>> = {
  
  "bash": kernel(),
  "design.preview": kernel(),
  "design.read": kernel(),
  "design.transition": kernel(),
  "design.write": kernel(),
  "diff.read": kernel(),
  "file.delete": kernel(),
  "file.edit": kernel(),
  "file.glob": kernel(),
  "file.list": kernel(),
  "file.multi_edit": kernel(),
  "file.read": kernel(),
  "file.write": kernel(),
  "python.run": kernel(),
  "rg": kernel(),
  "run": kernel(),
  "worktree.create": kernel(),
  "worktree.list": kernel(),
  "worktree.remove": kernel(),
  "worktree.select": kernel(),

  
  ...Object.fromEntries(BROWSER_TOOLS.map(({ name }) => [browserToolId(name), authority()])),
  
  
  "command.manage": host(),
  "media.generate": host(),
  "media.speak": host(),
  "media.transcribe": host(),
  "media.video": host(),
  "tools.invalid": host(),
  "webSearch": host(),

  
  
  
  
  
  "agent.discover": authority(),
  "agent.execute": authority(),
  "acceptance.review": authority(),
  
  "closeout.report": authority(),
  "code.result": authority(),
  "code.run": authority(),
  "code.tools": authority(),
  "code.wait": authority(),
  "mcp.disable": authority(),
  "mcp.enable": authority(),
  "mcp.inspect": authority(),
  "mcp.invoke": authority(),
  "mcp.list": authority(),
  "computer.use": authority("device"),
  "context.read": authority(),
  "design.implement": authority(),
  "flow.message.read": authority(),
  "flow.background.list": authority(),
  "flow.background.read": authority(),
  "flow.background.propose": authority(),
  
  "file.generate": authority("workspace"),
  "flow.post": authority(),
  
  
  "media.read": authority(),
  
  "memory.read": authority(),
  "memory.write": authority(),
  "office.extract": authority(),
  "git.merge.analyze": authority(),
  "git.merge.cancel": authority(),
  "git.merge.create": authority(),
  "git.merge.propose": authority(),
  "git.merge.read": authority(),
  "git.merge.resume": authority(),
  ...Object.fromEntries(
    conversationMergeWorkerProfile.allowedCapabilities.map(id => [id, authority("workspace")]),
  ),
  
  "git.pr.read": authority(),
  "goal.update": authority(),
  "human.ask": authority(),
  "media.cancel": authority(),
  "media.list": authority(),
  "media.models": authority(),
  "media.status": authority(),
  "mode.switch": authority(),
  "peer.update": authority(),
  "peer.recruit": authority(),
  "peer.directory": authority(),
  "peer.rules": authority(),
  "peer.ask": authority(),
  "peer.peek": authority(),
  "peer.reply": authority(),
  "peer.tell": authority(),
  "plan.execute": authority(),
  "plan.propose": authority(),
  "presentation.select": authority(),
  "session.control": authority(),
  "session.list": authority(),
  "session.read": authority(),
  "session.search": authority(),
  "session.send": authority(),
  "session.status": authority(),
  "session.tail": authority(),
  "session.wait": authority(),
  "skill.load": authority(),
  
  
  
  "subagent.delegate": { ...authority(), idleTimeoutMs: 5 * 60_000 },
  "subagent.lifecycle": authority(),
  
  "super.clear": authority(),
  "super.close": authority(),
  "super.message": authority(),
  "super.plan": authority(),
  "task.create": authority(),
  "task.get": authority(),
  "task.list": authority(),
  "task.update": authority(),
  "thread.close": authority(),
  "thread.handoff": authority(),
  "thread.handoff.accept": authority(),
  "thread.handoff.decline": authority(),
  "thread.handoff.withdraw": authority(),
  "thread.inspect": authority(),
  "thread.send": authority(),
  "thread.start": authority(),
  "thread.stop": authority(),
  "thread.schedule": authority(),
  "thread.wait": authority(),
  "task.watch": authority(),
};


export const LOCAL_GATEWAY_DEFAULT_TOOL_IDS: readonly string[] = Object.freeze(
  Object.entries(TOOL_PLACEMENTS)
    .filter(([, spec]) => spec.placement === "authority")
    .map(([id]) => id),
);









export const READ_ONLY_AUTHORITY_TOOL_IDS: ReadonlySet<string> = new Set([
  ...BROWSER_TOOLS.filter(({ annotations }) => annotations?.readOnlyHint).map(({ name }) => browserToolId(name)),
  "acceptance.review",
  "agent.discover",
  "agent.execute",
  "code.result",
  "code.run",
  "code.tools",
  "code.wait",
  "context.read",
  "flow.message.read",
  "flow.background.list",
  "flow.background.read",
  "flow.background.propose",
  "flow.post",
  "git.merge.read",
  "git.pr.read",
  "goal.update",
  "mcp.enable",
  "mcp.inspect",
  "mcp.invoke",
  "mcp.list",
  "media.list",
  "media.models",
  "media.read",
  "media.status",
  "memory.read",
  "office.extract",
  "peer.update",
  "peer.recruit",
  "peer.directory",
  "peer.rules",
  "peer.ask",
  "peer.peek",
  "peer.reply",
  "peer.tell",
  "session.list",
  "session.read",
  "session.search",
  "session.status",
  "session.tail",
  "session.wait",
  "skill.load",
  "task.get",
  "task.list",
  "thread.close",
  "thread.handoff",
  "thread.handoff.accept",
  "thread.handoff.decline",
  "thread.handoff.withdraw",
  "thread.inspect",
  "thread.send",
  "thread.start",
  "thread.stop",
  "thread.schedule",
  "thread.wait",
]);


export interface LocalGatewayToolEntry {
  
  readonly name: string;
  
  readonly modelName: string;
  readonly mutability: "read" | "write";
}


export const LOCAL_GATEWAY_DEFAULT_TOOL_ENTRIES: readonly LocalGatewayToolEntry[] = Object.freeze(
  LOCAL_GATEWAY_DEFAULT_TOOL_IDS.map((name): LocalGatewayToolEntry => ({
    name,
    modelName: toModelToolName(name, true),
    mutability: READ_ONLY_AUTHORITY_TOOL_IDS.has(name) ? "read" : "write",
  })),
);


export const PLACEMENT_PREFIXES: ReadonlyArray<{ prefix: string; spec: ToolPlacementSpec }> = [
  { prefix: "mcp.", spec: host() },
];


export const CONDITIONAL_TOOL_IDS: ReadonlySet<string> = new Set(["file.generate", "python.run"]);


export const PROVIDER_TOOL_IDS: ReadonlySet<string> = new Set([
  "computer.use",
  ...BROWSER_TOOLS.map(({ name }) => browserToolId(name)),
  ...conversationMergeWorkerProfile.allowedCapabilities,
]);







export const COMPOSED_TOOL_IDS: ReadonlySet<string> = new Set([
  "memory.read",
  "memory.write",
  "super.clear",
  "super.close",
  "super.message",
  "super.plan",
]);

export type PlacementSource = "registry" | "prefix" | "provider";

export function classifyTool(toolId: string): ToolPlacementSpec & { source: PlacementSource } {
  const exact = TOOL_PLACEMENTS[toolId];
  if (exact) return { ...exact, source: "registry" };
  for (const rule of PLACEMENT_PREFIXES)
    if (toolId.startsWith(rule.prefix)) return { ...rule.spec, source: "prefix" };
  
  return { ...host(), source: "provider" };
}

export function placementFor(toolId: string): ToolPlacement {
  return classifyTool(toolId).placement;
}

const PLACEMENT_ROUTES: Readonly<Record<ToolPlacement, ToolRoute>> = {
  kernel: "native",
  host: "rpc",
  authority: "gateway",
  client: "excluded",
};


export function routeFor(placement: ToolPlacement): ToolRoute {
  return PLACEMENT_ROUTES[placement];
}


export const SIDECAR_NATIVE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "echo",
  "file.read",
  "file.list",
  "file.glob",
  "stat-batch",
  "rg",
  "grep.search",
]);


export function engineRouteFor(toolId: string): "native" | "rpc" | null {
  const route = routeFor(placementFor(toolId));
  if (route === "excluded") return null;
  
  
  if (SIDECAR_NATIVE_TOOL_NAMES.has(toolId)) return "native";
  return "rpc";
}









export interface ExecutableToolSet {
  
  readonly native: ReadonlySet<string>;
  
  readonly host: ReadonlySet<string>;
  
  readonly hostDiscovered: (toolId: string) => boolean;
  
  readonly gateway: ReadonlySet<string>;
}


export function executableRouteFor(
  toolId: string,
  executable: ExecutableToolSet,
): "native" | "rpc" | null {
  const placement = placementFor(toolId);
  if (placement === "client") return null;
  if (executable.native.has(toolId)) return "native";
  switch (placement) {
    case "kernel":
    case "host":
      
      
      
      return executable.host.has(toolId) ||
        executable.host.has(toModelToolName(toolId, true)) ||
        executable.hostDiscovered(toolId)
        ? "rpc"
        : null;
    case "authority":
      return executable.gateway.has(toolId) ? "rpc" : null;
    default:
      return null;
  }
}

let staticHostNames: ReadonlySet<string> | undefined;
const NO_GATEWAY_TOOLS: ReadonlySet<string> = new Set();









export function executableToolSet(
  capabilities: DeploymentCapabilities,
): ExecutableToolSet {
  staticHostNames ??= new Set(staticHostToolNames());
  return {
    native: SIDECAR_NATIVE_TOOL_NAMES,
    host: staticHostNames,
    hostDiscovered: isDiscoverableHostToolName,
    
    
    gateway: capabilities.gatewayCallback
      ? capabilities.gatewayTools
      : NO_GATEWAY_TOOLS,
  };
}







export function declaredToolRoute(
  name: string,
  runtimeName: string,
): "native" | "rpc" {
  return name === runtimeName && engineRouteFor(runtimeName) === "native"
    ? "native"
    : "rpc";
}










export function executableToolDeclarations<T extends { name: string; runtimeName: string }>(
  tools: readonly T[],
  executable: ExecutableToolSet,
): T[] {
  const declarations: T[] = [];
  for (const tool of tools) {
    if (executableRouteFor(tool.runtimeName, executable) === null) continue;
    declarations.push(tool);
  }
  return declarations;
}

function toolReachable(
  toolId: string,
  spec: ToolPlacementSpec,
  deployment: ToolDeployment,
  capabilities: DeploymentCapabilities,
): boolean {
  switch (spec.placement) {
    case "kernel":
    case "host":
      return true;
    case "authority":
      
      return (
        capabilities.gatewayCallback &&
        capabilities.gatewayTools.has(toolId) &&
        (!spec.capabilities.includes("device") || deployment === "local")
      );
    case "client":
      return deployment === "local" && capabilities.localClient;
  }
}


export function resolveReachableTools(
  deployment: ToolDeployment,
  capabilities: DeploymentCapabilities,
  toolIds: Iterable<string> = Object.keys(TOOL_PLACEMENTS),
): string[] {
  return [...toolIds].filter((toolId) =>
    toolReachable(toolId, classifyTool(toolId), deployment, capabilities),
  );
}


export function resolveDeploymentCapabilities(
  deployment: ToolDeployment = synaxDeployment(),
): DeploymentCapabilities {
  const local = deployment === "local";
  const allowlist = gatewayToolAllowlistFromEnv();
  return {
    localClient: local,
    delegatedToken: !local,
    gatewayCallback:
      local || (gatewayCallbackUrlFromEnv() !== "" && (allowlist?.length ?? 0) > 0),
    gatewayTools: new Set(
      allowlist ?? (local ? LOCAL_GATEWAY_DEFAULT_TOOL_IDS : []),
    ),
  };
}
