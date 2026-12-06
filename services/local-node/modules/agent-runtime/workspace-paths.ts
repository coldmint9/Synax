import fs from "node:fs";
import path from "node:path";
import { isWithinWorkspace } from "../project-workspace.js";
import { AgentValidationError } from "./runtime-errors.js";






export function assertRelativePath(relativePath: string): string {
  const clean = relativePath.replace(/\\/g, "/").trim();
  if (
    !clean ||
    clean === "." ||
    clean.startsWith("/") ||
    clean.includes("\0")
  ) {
    throw new AgentValidationError(
      "File path must be a workspace-relative path.",
    );
  }
  const parts = clean.split("/");
  if (parts.includes("..")) {
    throw new AgentValidationError(
      "File path is outside the visible workspace.",
    );
  }
  return clean;
}

export function resolveSafeFile(
  workspacePath: string,
  relativePath: string,
): string {
  const clean = assertRelativePath(relativePath);
  const root = path.resolve(workspacePath);
  const absolute = path.resolve(root, clean);
  if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) {
    throw new AgentValidationError("File path is outside the workspace.");
  }
  if (
    fs.existsSync(absolute) &&
    !isWithinWorkspace(fs.realpathSync(root), fs.realpathSync(absolute))
  ) {
    throw new AgentValidationError("File path is outside the workspace.");
  }
  return absolute;
}
