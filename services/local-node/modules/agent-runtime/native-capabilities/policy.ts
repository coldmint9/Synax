import type { AgentSession } from "../contracts.js";

export const NATIVE_PROTOCOL_IDS = new Set([
  "agent.discover",
  "agent.execute",
  "mcp.list",
  "mcp.inspect",
  "mcp.enable",
  "mcp.disable",
  "mcp.invoke",
]);


export function nativeCapabilitiesEnabled(session: AgentSession): boolean {
  const backend = session.sessionMetadata?.backend as { id?: string } | undefined;
  return !["git-manager", "git-merge-worker"].includes(session.profileId) &&
    (!backend?.id || backend.id === "native");
}










export const DIRECTORY_INDEX_TOKEN_BUDGET = 8000;











export const DECLARED_TOOL_TOKEN_BUDGET = 24000;


export const CORE_TOOL_IDS = new Set([
  "agent.discover",
  "agent.execute",
  "code.result",
  "file.read", "file.list", "file.glob", "rg", "context.read", "diff.read",
  "media.read", "media.transcribe",
  
  
  
  "session.read",
  
  "webSearch",
  
  
  "file.edit", "file.multi_edit", "file.write", "file.generate", "bash", "run", "python.run", "command.manage", "subagent.delegate",
  "task.watch", "task.create", "task.update", "task.get", "task.list",
  
  "memory.read", "memory.write",
  
  "mcp.list", "mcp.inspect", "mcp.enable", "mcp.disable", "mcp.invoke",
  "human.ask", "plan.propose", "plan.execute", "mode.switch",
  "acceptance.review", "goal.update", "closeout.report", "skill.load", "presentation.select", "tools.invalid",
  
  "super.plan", "super.message", "super.close", "super.clear",
  "git.pr.read", "git.merge.create", "git.merge.analyze", "git.merge.read", "git.merge.propose",
]);
