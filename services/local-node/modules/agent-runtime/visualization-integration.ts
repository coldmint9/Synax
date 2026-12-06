import { createHash } from "node:crypto";
import { agentRuntimeStore as store } from "./session-store.js";
import { parseVisualization, fragmentError } from "./visualization-manifest.js";
import {
  hasVisualization,
  visualizationBlocks,
} from "./visualization-protocol.js";
import {
  readVisualizationFile,
  visualizationReadError,
} from "./visualization-file.js";
import { resolveSessionWorkspaceRoots } from "./tools/workspace.js";
import { workspaceRootHostPath } from "../project-workspace.js";

export interface InlineVisualizationMetadata {
  id: string;
  html?: string;
  title?: string;
  mode?: "wide";
  error?: string;
  
  start: number;
  end: number;
}



export function withoutVisualizationDeclarations(content: string): string {
  let result = content;
  for (const block of visualizationBlocks(content).reverse()) {
    result = result.slice(0, block.start) + result.slice(block.end);
  }
  return result.replace(/\n{3,}/g, "\n\n").trim();
}


export function snapshotVisualization(
  sessionId: string,
  content: string,
  id: string,
): InlineVisualizationMetadata | null {
  if (!hasVisualization(content)) return null;
  const declaration = parseVisualization(content);
  if (!declaration) return null;
  const { sourcePath, ...preview } = declaration;
  if (sourcePath && !preview.error) {
    try {
      const session = store.getSession(sessionId);
      const roots = resolveSessionWorkspaceRoots(sessionId, session.projectId)
        .filter((root) => root.status === "available")
        .map(workspaceRootHostPath);
      const html = readVisualizationFile(sourcePath, roots);
      const error = fragmentError(html);
      if (error) preview.error = error;
      else preview.html = html;
    } catch (error) {
      preview.error = visualizationReadError(error);
    }
  }
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
  return {
    id: `${id}:${hash}`,
    ...preview,
  } satisfies InlineVisualizationMetadata;
}
