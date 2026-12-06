import type { PermissionDecision } from "../../../adapters/transport/agentRuntime";

import { canonicalToolId } from "../toolCallPresentation";

export type ApprovalAskKind =
  | "delete"
  | "write"
  | "read"
  | "run"
  | "network"
  | "search"
  | "tool";

export interface ApprovalAsk {
  kind: ApprovalAskKind;
  
  target: string;
}

function words(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function argsRecord(permission: PermissionDecision): Record<string, unknown> {
  const args = permission.metadata?.args;
  return args && typeof args === "object"
    ? (args as Record<string, unknown>)
    : {};
}

function approvedPaths(permission: PermissionDecision): string[] {
  const paths = permission.metadata?.approvalPaths;
  return Array.isArray(paths)
    ? paths.filter((value): value is string => typeof value === "string")
    : [];
}


function targetPath(
  permission: PermissionDecision,
  args: Record<string, unknown>,
): string | null {
  return words(args.file_path) ?? words(args.path) ??
    approvedPaths(permission)[0] ?? words(permission.patterns[0]);
}

function commandText(
  permission: PermissionDecision,
  args: Record<string, unknown>,
): string | null {
  const command =
    words(permission.metadata?.command) ?? words(args.command);
  if (command) return command;
  const argv = Array.isArray(args.argv)
    ? args.argv.filter((value): value is string => typeof value === "string")
    : [];
  return argv.length ? argv.join(" ") : null;
}






export function resolveApprovalAsk(
  permission: PermissionDecision,
): ApprovalAsk {
  if (permission.metadata?.approvalSource === "delegated-acp") {
    const host = words(permission.metadata.hostId);
    const operation = words(permission.metadata.delegatedOperation);
    return { kind: "tool", target: [host, operation].filter(Boolean).join(" · ") };
  }
  const args = argsRecord(permission);
  const toolId = canonicalToolId(words(permission.metadata?.toolId) ?? "");
  const gate = permission.internalGate;
  const path = targetPath(permission, args);
  const command = commandText(permission, args);
  const subject = path ?? command ?? toolId;

  if (gate === "delete" || toolId === "file.delete")
    return { kind: "delete", target: subject };

  if (gate === "external_path")
    return {
      kind: permission.coarseCategory === "write" ? "write" : "read",
      target: subject,
    };

  if (
    gate === "write" ||
    toolId === "file.write" ||
    toolId === "file.edit" ||
    toolId === "file.multi_edit" ||
    toolId === "file.generate"
  )
    return { kind: "write", target: subject };

  if (toolId === "file.read") return { kind: "read", target: subject };

  if (toolId === "webSearch" || toolId === "web.search")
    return {
      kind: "search",
      target: words(args.query) ?? subject,
    };

  if (toolId.startsWith("browser."))
    return {
      kind: "network",
      target: words(args.url) ?? subject,
    };

  if (command && (toolId === "bash" || toolId === "run"))
    return { kind: "run", target: command };

  if (permission.coarseCategory === "external_execution")
    return { kind: "tool", target: toolId || subject };

  if (gate === "network")
    return { kind: "network", target: subject };

  if (command) return { kind: "run", target: command };

  return { kind: "tool", target: toolId || subject };
}
