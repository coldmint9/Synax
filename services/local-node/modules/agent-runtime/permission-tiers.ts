import type {
  PermissionOverrides,
  PermissionRule,
  PermissionTier,
  PermissionTierInput,
} from "./contracts.js";
import { applyPermissionOverrides } from "./permission-overrides.js";








export function canonicalPermissionTier(tier: PermissionTierInput): PermissionTier {
  return tier === "unrestricted" ? "unrestricted" : "auto";
}

export function permissionRulesForTier(tier: PermissionTierInput): PermissionRule[] {
  tier = canonicalPermissionTier(tier);
  if (tier === "unrestricted")
    return [
      {
        gate: "*",
        pattern: "*",
        action: "allow",
        reason: "Unrestricted access.",
      },
    ];
  return [
    {
      gate: "approval_mode",
      pattern: tier,
      action: "ask",
      reason: "Runtime risk review is authoritative.",
    },
    {
      gate: "read",
      pattern: "*",
      action: "allow",
      reason: "Ordinary workspace reads are allowed.",
    },
    {
      gate: "write",
      pattern: "*",
      action: "allow",
      reason: "Ordinary workspace edits are allowed.",
    },
    {
      gate: "delete",
      pattern: "*",
      action: "ask",
      reason: "Deletion requires approval.",
    },
    { gate: "shell", pattern: "read", action: "allow" },
    {
      gate: "shell",
      pattern: "write",
      action: "ask",
      reason: "Unknown or mutating commands require approval.",
    },
    {
      gate: "external_path",
      pattern: "*",
      action: "ask",
      reason: "External file access requires approval.",
    },
    {
      gate: "network",
      pattern: "*",
      action: "ask",
      reason: "Network access is reviewed per operation.",
    },
  ];
}

export function permissionTierFromRules(
  rules: PermissionRule[],
): PermissionTier | undefined {
  const modes = rules
    .filter((rule) => rule.gate === "approval_mode")
    .map((rule) => rule.pattern);
  if (modes.some((mode) => ["boundary", "auto", "readonly", "readwrite"].includes(mode)))
    return "auto";
  if (
    rules.some(
      (rule) =>
        rule.gate === "*" && rule.pattern === "*" && rule.action === "allow",
    )
  )
    return "unrestricted";
  return undefined;
}

export function isUnrestrictedPermissionRules(
  rules: PermissionRule[],
): boolean {
  return permissionTierFromRules(rules) === "unrestricted";
}


export function sessionAccess(
  rules: PermissionRule[],
): "readOnly" | "workspaceWrite" {
  let decision: PermissionRule["action"] | undefined;
  for (const rule of rules) {
    
    
    if ((rule.gate === "write" || rule.gate === "*") && rule.pattern === "*")
      decision = rule.action;
  }
  return decision === "deny" ? "readOnly" : "workspaceWrite";
}











export function sessionPolicyUpdate(rules: PermissionRule[]): {
  access: "readOnly" | "workspaceWrite";
  unrestricted: boolean;
  approval: "never" | "onRisk";
  rules: Array<{ pattern: string; action: "allow" | "ask" | "deny" }>;
} {
  const unrestricted = isUnrestrictedPermissionRules(rules);
  return {
    access: sessionAccess(rules),
    unrestricted,
    approval: unrestricted ? "never" : "onRisk",
    rules: unrestricted ? [{ pattern: "*", action: "allow" }] : [],
  };
}

export function resolveSessionPermissionRules(
  profileDefaults: PermissionRule[],
  input: {
    permissionTier?: PermissionTierInput;
    permissionOverrides?: PermissionOverrides;
  },
): PermissionRule[] {
  return applyPermissionOverrides(
    input.permissionTier
      ? permissionRulesForTier(input.permissionTier)
      : profileDefaults,
    input.permissionOverrides,
  );
}
