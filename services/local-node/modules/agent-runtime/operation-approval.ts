import { BROWSER_TOOLS, browserToolId, isBrowserMcpTool } from "../../../mcp/browser/browser-manifest.js";
import fs from "node:fs";
import path from "node:path";
import type { PermissionRequestInput } from "./permission-policy.js";
import type { InternalGate, PermissionAction } from "./contracts.js";
import { permissionTierFromRules } from "./permission-tiers.js";
import {
  sandboxPolicy,
  SandboxViolationError,
  PATH_EXTRACTORS,
  sandboxConfigForSession,
} from "./sandbox/index.js";
import { workspaceRoot } from "./tools/workspace.js";
import {
  reviewArgv,
  reviewShellText,
  type CommandReview,
  type CommandReviewContext,
  type PathCheck,
} from "./command-review.js";
import type { CommandJudgeRequest } from "./command-risk-judge.js";

export interface OperationReview {
  action: PermissionAction;
  reason: string;
  paths: string[];
  gate?: InternalGate;
  




  grantable: boolean;
  




  judge?: Omit<CommandJudgeRequest, "sessionId" | "projectId">;
}

const SENSITIVE_PATH =
  /(?:^|[\\/])(?:\.ssh|\.aws|\.gnupg|\.git|\.env(?:\.[^\\/]*)?|credentials?)(?:[\\/]|$)|\.(?:key|pem|p12|pfx)$/i;

const SECRET_PATH =
  /(?:^|[\\/])(?:\.ssh|\.aws|\.gnupg|\.env(?:\.[^\\/]*)?|credentials?|\.netrc|\.npmrc|\.pypirc|\.docker[\\/]config\.json|\.kube[\\/]config)(?:[\\/]|$)|\.(?:key|pem|p12|pfx)$/i;

function isPublicSystemFile(target: string): boolean {
  const roots = [
    "/usr/share",
    "/usr/include",
    "/System/Library",
    "/Library/Developer/CommandLineTools/SDKs",
    "/etc/hosts",
    "/private/etc/hosts",
  ];
  if (
    !roots.some((root) => target === root || target.startsWith(root + path.sep))
  )
    return false;
  try {
    const file = fs.statSync(target);
    if (!file.isFile() || file.uid !== 0 || !(file.mode & 0o004)) return false;
    for (let dir = path.dirname(target); ; dir = path.dirname(dir)) {
      if (!(fs.statSync(dir).mode & 0o001)) return false;
      if (dir === path.dirname(dir)) return true;
    }
  } catch {
    return false;
  }
}

function workspaceExecutable(
  command: string,
  cwd: string,
  sessionId: string,
): string | null {
  const roots = [
    workspaceRoot(sessionId),
    ...(sandboxConfigForSession(sessionId).workspaceRoots ?? []),
  ].map((root) => {
    try {
      return fs.realpathSync(root);
    } catch {
      return path.resolve(root);
    }
  });
  const directories = (process.env.PATH ?? "").split(path.delimiter);
  const names =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
          .split(";")
          .map((ext) => command + ext)
      : [command];
  if (process.platform === "win32") directories.unshift(cwd);
  for (const directory of directories)
    for (const name of names) {
      try {
        const candidate = path.resolve(cwd, directory || ".", name);
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        const real = fs.realpathSync(candidate);
        return roots.some(
          (root) => real === root || real.startsWith(root + path.sep),
        )
          ? real
          : null;
      } catch {
      }
    }
  return null;
}


export function reviewOperation(
  input: PermissionRequestInput,
): OperationReview | null {
  const mode = permissionTierFromRules(input.rules ?? []);
  if (!mode || mode === "unrestricted") return null;
  const toolId =
    typeof input.metadata?.toolId === "string" ? input.metadata.toolId : "";
  const args = (input.metadata?.args ?? {}) as Record<string, unknown>;
  const command = toolId === "run" || toolId === "python.run" ? null :
    typeof input.metadata?.command === "string"
      ? input.metadata.command
      : typeof args.command === "string"
        ? args.command
        : null;
  const shell = input.internalGate === "shell" || input.category === "shell";
  const paths = new Set<string>();
  let external = input.internalGate === "external_path";
  let sensitive = false;
  const request = (
    reason: string,
    gate?: InternalGate,
    grantable = false,
  ): OperationReview => ({
    action: "ask",
    reason,
    paths: [...paths],
    gate,
    grantable,
  });
  if (input.category === "high_risk" || input.category === "external_execution")
    return request(
      "High-risk or externally executed operations require explicit approval.",
    );
  const root = workspaceRoot(input.sessionId);
  const candidates =
    PATH_EXTRACTORS[toolId]?.(args, root) ??
    (typeof args.path === "string" ? [args.path] : []);
  if (shell && typeof args.workdir === "string") candidates.push(args.workdir);
  for (const candidate of candidates) {
    if (typeof candidate !== "string")
      return request("Invalid or unknown file scope requires approval.");
    try {
      const resolved = sandboxPolicy.resolve(
        candidate,
        root,
        input.sessionId,
        toolId,
      );
      sensitive ||= SENSITIVE_PATH.test(resolved);
    } catch (error) {
      if (!(error instanceof SandboxViolationError))
        return request("The file scope could not be verified.");
      if (error.violation.kind === "null_byte")
        return { action: "deny", reason: error.message, paths: [], grantable: false };
      if (error.violation.resolvedPath) paths.add(error.violation.resolvedPath);
      external ||=
        error.violation.kind === "boundary_escape" ||
        error.violation.kind === "symlink_escape";
      sensitive ||=
        SENSITIVE_PATH.test(error.violation.resolvedPath ?? candidate) ||
        error.violation.kind === "blocked_extension";
    }
  }
  if (
    external &&
    mode === "auto" &&
    toolId === "file.read" &&
    !sensitive &&
    paths.size > 0 &&
    [...paths].every(isPublicSystemFile)
  ) {
    return {
      action: "allow",
      reason:
        "Automatic review: read-only access to a public, root-owned system reference file.",
      paths: [...paths],
      gate: "external_path",
      grantable: true,
    };
  }
  if (external)
    return request(
      "Access outside the workspace requires approval for this operation.",
      "external_path",
    );
  if (sensitive)
    return request(
      "This operation may access credentials or repository control files. Confirm it explicitly.",
    );
  if (input.internalGate === "delete")
    return request("Deleting files requires explicit approval.", "delete", true);
  const browserTool = isBrowserMcpTool(toolId)
    ? BROWSER_TOOLS.find(({ name }) => browserToolId(name) === toolId)
    : undefined;
  const network =
    input.internalGate === "network" ||
    toolId === "webSearch" ||
    (input.category === "mcp" && browserTool?.annotations?.readOnlyHint !== true);
  if (network)
    return request(
      "Network access requires approval for this operation.",
      "network",
    );
  if (shell) return reviewShellOperation(input, toolId, args, command);
  return null;
}

function commandContext(sessionId: string, cwd: string): CommandReviewContext {
  const root = workspaceRoot(sessionId);
  return {
    cwd,
    home: process.env.HOME,
    checkPath(absolute: string, write: boolean): PathCheck {
      try {
        const resolved = sandboxPolicy.resolve(absolute, root, sessionId, "bash");
        return (write ? SENSITIVE_PATH : SECRET_PATH).test(resolved)
          ? { kind: "sensitive", resolved }
          : { kind: "ok" };
      } catch (error) {
        if (!(error instanceof SandboxViolationError))
          return { kind: "invalid", reason: "The file scope could not be verified." };
        const { kind, resolvedPath } = error.violation;
        const resolved = resolvedPath ?? absolute;
        if (kind === "null_byte") return { kind: "invalid", reason: error.message };
        if (kind === "boundary_escape" || kind === "symlink_escape") {
          if (!write && !SECRET_PATH.test(resolved) && isPublicSystemFile(resolved)) return { kind: "ok" };
          return { kind: "external", resolved };
        }
        if (kind === "blocked_extension") return { kind: "sensitive", resolved };
        return { kind: "ok" };
      }
    },
    shadowedExecutable: (program, directory) => workspaceExecutable(program, directory, sessionId),
  };
}

function reviewShellOperation(
  input: PermissionRequestInput,
  toolId: string,
  args: Record<string, unknown>,
  command: string | null,
): OperationReview {
  const root = workspaceRoot(input.sessionId);
  const cwd = typeof args.workdir === "string" ? path.resolve(root, args.workdir) : root;
  const relativeCwd = path.relative(root, cwd) || ".";
  const script = (language: string, source: string): OperationReview => ({
    action: "ask",
    reason: "Scripts run arbitrary code. Confirm before running it.",
    paths: [],
    gate: "shell",
    grantable: true,
    judge: { kind: "script", language, subject: source, cwd: relativeCwd, findings: [] },
  });
  if (toolId === "python.run" && typeof args.code === "string") return script("python", args.code);
  if (toolId === "run") {
    if (Array.isArray(args.argv) && args.argv.every((token) => typeof token === "string")) {
      const argv = args.argv as string[];
      return fromCommandReview(reviewArgv(argv, commandContext(input.sessionId, cwd)), {
        kind: "argv", subject: JSON.stringify(argv), cwd: relativeCwd,
      });
    }
    const source = Array.isArray(args.source) ? args.source.join("\n") : args.source;
    if (typeof source === "string" && typeof args.language === "string") return script(args.language, source);
    return {
      action: "ask",
      reason: "Run commands and scripts require explicit approval in this mode.",
      paths: [],
      gate: "shell",
      grantable: true,
    };
  }
  if (command === null || !command.trim())
    return {
      action: "ask",
      reason: "The command could not be read for review. Confirm it explicitly.",
      paths: [],
      gate: "shell",
      grantable: false,
    };
  return fromCommandReview(reviewShellText(command, commandContext(input.sessionId, cwd)), {
    kind: "shell", subject: command, cwd: relativeCwd,
  });
}

function fromCommandReview(
  review: CommandReview,
  subject: Pick<CommandJudgeRequest, "kind" | "subject" | "cwd">,
): OperationReview {
  const paths = review.externalPaths;
  if (review.outcome === "allow")
    return { action: "allow", reason: review.reason, paths, gate: "shell", grantable: true };
  if (review.outcome === "judge")
    return {
      action: "ask",
      reason: `This command runs code the rules cannot verify (${review.reason}). Confirm it explicitly.`,
      paths,
      gate: "shell",
      grantable: true,
      judge: { ...subject, findings: review.findings.filter((finding) => finding.kind === "execute" || finding.kind === "unknown") },
    };
  const kind = review.decisive?.kind;
  const gate: InternalGate = kind === "network" ? "network" : kind === "external" ? "external_path" : "shell";
  return {
    action: review.outcome === "deny" ? "deny" : "ask",
    reason: kind === "network"
      ? `Network access requires approval for this operation (${review.reason}).`
      : kind === "external"
        ? `Access outside the workspace requires approval for this operation (${review.reason}).`
        : `${review.reason}. Confirm it explicitly.`,
    paths,
    gate,
    
    grantable: !["network", "external", "sensitive", "shadowed", "invalid"].includes(kind ?? ""),
  };
}
