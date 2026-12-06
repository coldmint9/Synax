import fs from "node:fs";
import path from "node:path";
import {
  physicalLocationKey,
  type WorkspaceLocation,
} from "../workspace-location.js";




















export function linkedWorktreeGitDir(
  location: WorkspaceLocation,
): string | null {
  
  if (location.kind !== "host") return null;
  const pointer = path.join(location.path, ".git");
  let info: fs.Stats;
  try {
    info = fs.statSync(pointer);
  } catch {
    return null;
  }
  
  if (!info.isFile()) return null;
  let content: string;
  try {
    content = fs.readFileSync(pointer, "utf8");
  } catch {
    return null;
  }
  const target = /^gitdir:\s*(.+)$/im.exec(content)?.[1]?.trim();
  return target ? path.resolve(location.path, target) : null;
}








export function isOrphanedWorktreeCheckout(
  location: WorkspaceLocation,
): boolean {
  const gitDir = linkedWorktreeGitDir(location);
  if (!gitDir) return false;
  try {
    if (!fs.statSync(path.join(gitDir, "HEAD")).isFile()) return true;
    const back = path.join(gitDir, "gitdir");
    if (!fs.statSync(back).isFile()) return true;
    return (
      canonicalFilePath(fs.readFileSync(back, "utf8").trim()) !==
      canonicalFilePath(path.join(location.path, ".git"))
    );
  } catch {
    return true;
  }
}

function canonicalFilePath(value: string): string {
  try {
    return fs.realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}


export function isMissingCheckout(location: WorkspaceLocation): boolean {
  
  if (location.kind !== "host") return false;
  try {
    return !fs.statSync(location.path).isDirectory();
  } catch {
    return true;
  }
}





export function recoverSessionCheckout(
  location: WorkspaceLocation,
  registered: WorkspaceLocation | undefined,
): WorkspaceLocation {
  if (!registered) return location;
  if (!isOrphanedWorktreeCheckout(location) && !isMissingCheckout(location))
    return location;
  
  if (physicalLocationKey(registered) === physicalLocationKey(location))
    return location;
  try {
    if (
      registered.kind === "host" &&
      !fs.statSync(registered.path).isDirectory()
    )
      return location;
  } catch {
    return location;
  }
  return registered;
}
