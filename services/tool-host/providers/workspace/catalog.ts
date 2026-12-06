














import * as z from "zod/v4";
import type { RegisteredTool } from "../../../local-node/modules/agent-runtime/contracts.js";
import { bashTool } from "../../../local-node/modules/agent-runtime/tools/bash.js";
import { diffReadTool } from "../../../local-node/modules/agent-runtime/tools/diff-read.js";
import { fileDeleteTool } from "../../../local-node/modules/agent-runtime/tools/file-delete.js";
import { fileGlobTool } from "../../../local-node/modules/agent-runtime/tools/file-glob.js";
import { fileListTool } from "../../../local-node/modules/agent-runtime/tools/file-list.js";
import { fileReadTool } from "../../../local-node/modules/agent-runtime/tools/file-read.js";
import { fileWriteTool } from "../../../local-node/modules/agent-runtime/tools/file-write.js";
import { editTool, multiEditTool } from "../../../local-node/modules/agent-runtime/tools/edit.js";
import { pythonRunTool } from "../../../local-node/modules/agent-runtime/tools/python-run.js";
import { rgTool } from "../../../local-node/modules/agent-runtime/tools/rg.js";
import { runTool } from "../../../local-node/modules/agent-runtime/tools/run.js";
import { webSearchTool } from "../../../local-node/modules/agent-runtime/tools/web-search.js";
import { resolvePythonRuntime } from "../../../local-node/infrastructure/runtime/python-runtime.js";
import type { ToolManifestEntry } from "../../protocol.js";
import { stripJsonSchemaDefaults, wireToolDescription } from "../../../local-node/modules/agent-runtime/wire-description.js";








export const WORKSPACE_TOOL_IDS = [
  "file.read",
  "file.list",
  "file.glob",
  "rg",
  "file.write",
  "file.delete",
  "bash",
  "run",
  "python.run",
  "file.edit",
  "file.multi_edit",
  "diff.read",
  "webSearch",
] as const;

export type WorkspaceToolId = (typeof WORKSPACE_TOOL_IDS)[number];

const WORKSPACE_TOOLS: Readonly<Record<WorkspaceToolId, RegisteredTool>> =
  Object.freeze({
    "file.read": fileReadTool,
    "file.list": fileListTool,
    "file.glob": fileGlobTool,
    rg: rgTool,
    "file.write": fileWriteTool,
    "file.delete": fileDeleteTool,
    bash: bashTool,
    run: runTool,
    "python.run": pythonRunTool,
    "file.edit": editTool,
    "file.multi_edit": multiEditTool,
    "diff.read": diffReadTool,
    webSearch: webSearchTool,
  });

export interface WorkspaceToolCatalogOptions {
  
  includePython?: boolean;
}


export function workspaceTools(
  options: WorkspaceToolCatalogOptions = {},
): RegisteredTool[] {
  const includePython =
    options.includePython ?? resolvePythonRuntime() !== undefined;
  return WORKSPACE_TOOL_IDS.filter(
    (id) => id !== "python.run" || includePython,
  ).map((id) => WORKSPACE_TOOLS[id]);
}


export function workspaceInputSchema(tool: RegisteredTool): Record<string, unknown> {
  if (!tool.inputSchema) return { type: "object" };
  
  return stripJsonSchemaDefaults(z.toJSONSchema(tool.inputSchema, {
    unrepresentable: "any",
    io: "input",
  })) as Record<string, unknown>;
}






export function workspaceManifestEntry(tool: RegisteredTool): ToolManifestEntry {
  return {
    name: tool.id,
    description: wireToolDescription(tool.description),
    inputSchema: workspaceInputSchema(tool),
    route: "rpc",
    ...(tool.category ? { category: tool.category } : {}),
    mutability: tool.mutability,
  };
}


export function workspaceManifest(
  options: WorkspaceToolCatalogOptions = {},
): ToolManifestEntry[] {
  return workspaceTools(options).map(workspaceManifestEntry);
}
