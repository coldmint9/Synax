import type {
  AgentSession,
  PermissionAction,
  PermissionRule,
  RegisteredTool,
} from "./contracts.js";
import { permissionTierFromRules } from "./permission-tiers.js";
import type { SessionSubmitApprovalRule } from "./sidecar/runtime-facade.js";
import { toolRegistry } from "./tool-registry.js";








export interface SessionEngineApproval {
  
  approval: "never" | "onRisk";
  
  rules: SessionSubmitApprovalRule[];
}


export interface SessionEngineApprovalTool {
  name: string;
  runtimeName: string;
}

interface GovernedTool {
  
  name: string;
  category?: string;
  internalGate?: string;
}

const ALL = "*";
















export function sessionEngineApproval(
  session: AgentSession,
  tools: readonly SessionEngineApprovalTool[] = [],
): SessionEngineApproval {
  return {
    
    approval:
      permissionTierFromRules(session.permissionRules ?? []) === "unrestricted"
        ? "never"
        : "onRisk",
    rules: projectRules(session, tools),
  };
}

function projectRules(
  session: AgentSession,
  tools: readonly SessionEngineApprovalTool[],
): SessionSubmitApprovalRule[] {
  const rules = session.permissionRules ?? [];
  
  if (!rules.some((rule) => rule.gate !== "approval_mode")) return [];
  const governed = governedTools(session, tools);
  const decisions: SessionSubmitApprovalRule[] = [];
  for (const tool of governed) {
    const action = projectedToolApproval(rules, tool);
    if (action) decisions.push({ pattern: tool.name, action });
  }
  if (decisions.length === 0) return [];
  
  const [first] = decisions;
  if (
    governed.length > 1 &&
    decisions.length === governed.length &&
    decisions.every((item) => item.action === first!.action)
  )
    return [{ pattern: ALL, action: first!.action }];
  return decisions.toSorted((a, b) => a.pattern.localeCompare(b.pattern));
}











export function projectedToolApproval(
  rules: readonly PermissionRule[],
  tool: Pick<GovernedTool, "category" | "internalGate">,
): PermissionAction | undefined {
  const governing = rules.filter(
    (rule) => rule.gate !== "approval_mode" && gateMatches(rule, tool),
  );
  const last = governing.at(-1);
  if (!last) return undefined;
  if (last.pattern === ALL) return last.action;
  return governing.every((rule) => rule.action === "deny") ? "deny" : "ask";
}


function gateMatches(
  rule: PermissionRule,
  tool: Pick<GovernedTool, "category" | "internalGate">,
): boolean {
  
  if (rule.gate === "task") return tool.internalGate === "task";
  if (rule.gate === ALL) return true;
  return (
    rule.gate === tool.category || rule.gate === (tool.internalGate ?? "none")
  );
}









function governedTools(
  session: AgentSession,
  tools: readonly SessionEngineApprovalTool[],
): GovernedTool[] {
  const registered = new Map<string, Omit<RegisteredTool, "execute">>(
    toolRegistry.listForSession(session.id).map((tool) => [tool.id, tool]),
  );
  if (tools.length > 0) {
    const governed = new Map<string, GovernedTool>();
    for (const tool of tools) {
      const entry = registered.get(tool.runtimeName);
      governed.set(tool.name, {
        name: tool.name,
        category: entry?.category,
        internalGate: entry?.internalGate,
      });
    }
    return [...governed.values()];
  }
  return [...registered.values()].map((tool) => ({
    name: tool.id,
    category: tool.category,
    internalGate: tool.internalGate,
  }));
}
