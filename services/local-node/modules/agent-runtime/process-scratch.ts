import { mkdir } from "node:fs/promises";
import fs from "node:fs";
import path from "node:path";
import { sessionHomeName } from "./tools/session-home.js";


export const PROCESS_SCRATCH_DIRECTORY = "process-scratch";

const PROCESS_DIRECTORY_NAMES = new Set([
  ".visual-check",
  ".visual-checks",
  ".visual-verify",
  ".visual-qa",
  ".acceptance-check",
  ".acceptance-shots",
  ".qa-check",
  ".qa-shots",
  ".qa-artifacts",
  ".agent-scratch",
  ".agent-tmp",
  ".agent-artifacts",
  ".process-scratch",
  ".verify-screenshots",
  ".check-screenshots",
  ".tmp-screenshots",
  ".screenshots",
  "visual-check",
  "visual-checks",
  "agent-scratch",
  "agent-tmp",
  "process-scratch",
]);


const PROCESS_DIRECTORY_PATTERN =
  /^\.(visual|acceptance|qa|verify)([-_.]?(check|checks|shots?|artifacts?|screenshots?|verify|qa))?$/i;

const ROOT_SCREENSHOT_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".tif",
  ".tiff",
  ".avif",
  ".heic",
  ".heif",
]);


const ROOT_ASSET_BASENAMES = new Set([
  "favicon",
  "favicon-16x16",
  "favicon-32x32",
  "apple-touch-icon",
  "android-chrome-192x192",
  "android-chrome-512x512",
  "logo",
  "icon",
  "og",
  "og-image",
  "og-img",
  "social",
  "social-card",
  "opengraph-image",
  "twitter-image",
  "banner",
  "poster",
  "tile",
  "mstile",
]);

export type ProcessArtifactReason = "process-directory" | "root-screenshot";

export interface ProcessArtifactBlock {
  blocked: true;
  relativePath: string;
  reason: ProcessArtifactReason;
}

export type ProcessWriteInspection = { blocked: false } | ProcessArtifactBlock;


export interface ProcessArtifactPolicy {
  directoryNames: string[];
  directoryPattern: string;
  rootScreenshotExtensions: string[];
  rootAssetBasenames: string[];
}



export function canonicalPath(absPath: string): string {
  const resolved = path.resolve(absPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    let current = path.dirname(resolved);
    while (!fs.existsSync(current)) {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      current = parent;
    }
    try {
      return path.resolve(fs.realpathSync(current), path.relative(current, resolved));
    } catch {
      return resolved;
    }
  }
}

export function processArtifactPolicy(): ProcessArtifactPolicy {
  return {
    directoryNames: [...PROCESS_DIRECTORY_NAMES],
    directoryPattern: PROCESS_DIRECTORY_PATTERN.source,
    rootScreenshotExtensions: [...ROOT_SCREENSHOT_EXTENSIONS],
    rootAssetBasenames: [...ROOT_ASSET_BASENAMES],
  };
}


export function sessionProcessScratchDir(dataRoot: string, sessionId: string): string {
  return path.join(dataRoot, PROCESS_SCRATCH_DIRECTORY, sessionHomeName(sessionId));
}


export async function ensureSessionProcessScratchDir(
  dataRoot: string,
  sessionId: string,
): Promise<string> {
  const directory = sessionProcessScratchDir(dataRoot, sessionId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return directory;
}

export function isInsideProcessScratch(absPath: string, scratchDir: string): boolean {
  const target = canonicalPath(absPath);
  const root = canonicalPath(scratchDir);
  return target === root || target.startsWith(root + path.sep);
}

function containingWorkspaceRoot(
  absPath: string,
  workspaceRoots: readonly string[],
): string | undefined {
  const target = canonicalPath(absPath);
  return [...workspaceRoots]
    .map((root) => canonicalPath(root))
    .sort((left, right) => right.length - left.length)
    .find((root) => target === root || target.startsWith(root + path.sep));
}

export function isProcessDirectoryName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  if (!normalized || normalized === "." || normalized === "..") return false;
  return PROCESS_DIRECTORY_NAMES.has(normalized) || PROCESS_DIRECTORY_PATTERN.test(normalized);
}

function isRootScreenshot(fileName: string): boolean {
  const ext = path.extname(fileName).toLowerCase();
  if (!ROOT_SCREENSHOT_EXTENSIONS.has(ext)) return false;
  const base = path.basename(fileName, ext).toLowerCase();
  return !ROOT_ASSET_BASENAMES.has(base);
}


export function inspectWorkspaceProcessWrite(
  absPath: string,
  workspaceRoots: readonly string[],
): ProcessWriteInspection {
  const target = canonicalPath(absPath);
  const root = containingWorkspaceRoot(target, workspaceRoots);
  if (!root || target === root) return { blocked: false };
  const relativePath = path.relative(root, target).split(path.sep).join("/");
  const segments = relativePath.split("/").filter(Boolean);
  if (segments.some((segment) => isProcessDirectoryName(segment))) {
    return { blocked: true, relativePath, reason: "process-directory" };
  }
  if (segments.length === 1 && isRootScreenshot(segments[0])) {
    return { blocked: true, relativePath, reason: "root-screenshot" };
  }
  return { blocked: false };
}

export function processArtifactWriteMessage(
  inspection: ProcessArtifactBlock,
  scratchDir: string,
): string {
  return (
    `Process artifacts cannot be written inside the workspace (refused: ${inspection.relativePath}). ` +
    `Write acceptance screenshots, visual-check dumps, and other throwaway process files under the session scratch directory instead: ${scratchDir}`
  );
}

export function assertAllowedWorkspaceWrite(
  absPath: string,
  workspaceRoots: readonly string[],
  scratchDir: string,
): void {
  if (isInsideProcessScratch(absPath, scratchDir)) return;
  const inspection = inspectWorkspaceProcessWrite(absPath, workspaceRoots);
  if (inspection.blocked) throw new Error(processArtifactWriteMessage(inspection, scratchDir));
}
