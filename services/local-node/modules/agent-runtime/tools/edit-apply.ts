













import fs from "node:fs";
import path from "node:path";
import type { ToolExecutionInput, ToolExecutionResult } from "../contracts.js";
import { isWithinWorkspace } from "../../project-workspace.js";
import {
  resolveWorkspacePath,
  sessionWorkspaceDirectories,
} from "./workspace.js";
import { DATA_ROOT } from "../../../infrastructure/runtime/env.js";
import { assertAllowedWorkspaceWrite, sessionProcessScratchDir } from "../process-scratch.js";
import {
  compareSessionFileRead,
  recordSessionFileDiscovery,
  recordSessionFileMutation,
  sessionFileReadForEdit,
} from "../read-tracker.js";
import {
  applyEditsWithRust,
  fileEditEngineEnabled,
  fileEditEngineMode,
  isFileEditEngineUnavailable,
} from "../sidecar/file-edit-engine.js";
import { applyEditsInTypeScript, writeBufferAtomic } from "../sidecar/file-edit-fallback.js";
import type { ExactEdit } from "./edit-types.js";
import {
  engineUnavailableDiagnostic,
  FileEditError,
  fileNotFoundDiagnostic,
  fileNotReadDiagnostic,
  noOpDiagnostic,
  oldStringEmptyDiagnostic,
  pathEscapeDiagnostic,
  staleBaselineDiagnostic,
  ioDiagnostic,
  type FileEditDiagnostic,
} from "./edit-diagnostics.js";


const MAX_TYPESCRIPT_BYTES = 8 * 1024 * 1024;

function normalizedRoot(root: string): string {
  try {
    return fs.realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}








function workspaceRootForPath(sessionId: string, absolute: string): string | undefined {
  const roots = sessionWorkspaceDirectories(sessionId)
    .map(normalizedRoot)
    .sort((left, right) => right.length - left.length);
  return roots.find((root) => isWithinWorkspace(root, absolute));
}

function invalid(edit: ExactEdit, editIndex: number, filePath: string): FileEditDiagnostic | undefined {
  if (!edit.oldString) return oldStringEmptyDiagnostic(filePath, editIndex);
  if (edit.oldString === edit.newString) return noOpDiagnostic(filePath, editIndex);
  return undefined;
}

function withPath(diagnostic: FileEditDiagnostic, filePath: string): FileEditError {
  return new FileEditError({ ...diagnostic, path: filePath });
}

function engineResult(input: {
  filePath: string;
  result: Record<string, unknown>;
}): ToolExecutionResult {
  const changed = input.result.changed !== false;
  const bytes = typeof input.result.bytes === "number" ? input.result.bytes : 0;
  const replacements = typeof input.result.replacements === "number"
    ? input.result.replacements
    : 0;
  const summary = changed
    ? `Edited ${input.filePath} (${replacements} replacement${replacements === 1 ? "" : "s"}).`
    : `No file changed; the edits produced the original content: ${input.filePath}.`;
  return {
    result: {
      path: input.filePath,
      changed,
      replacements,
      bytes,
      mode: input.result.mode ?? "rust",
    },
    displaySummary: summary,
    artifacts: [{ kind: "decision", title: "Edit file", summary, risk: "medium" }],
  };
}


export async function applyFileEdits(
  input: ToolExecutionInput,
  filePath: string,
  edits: readonly ExactEdit[],
): Promise<ToolExecutionResult> {
  if (edits.length === 0)
    throw withPath(oldStringEmptyDiagnostic(filePath), filePath);
  for (const [index, edit] of edits.entries()) {
    const problem = invalid(edit, index, filePath);
    if (problem) throw withPath(problem, filePath);
  }

  const read = sessionFileReadForEdit(input.sessionId, filePath);
  if (read.state === "missing")
    throw withPath(fileNotFoundDiagnostic(filePath), filePath);
  if (read.state === "unread")
    throw withPath(fileNotReadDiagnostic(filePath), filePath);
  if (read.state === "stale")
    throw withPath(staleBaselineDiagnostic(filePath), filePath);

  const resolved = resolveWorkspacePath(filePath, input.sessionId);
  assertAllowedWorkspaceWrite(
    resolved,
    sessionWorkspaceDirectories(input.sessionId),
    sessionProcessScratchDir(DATA_ROOT, input.sessionId),
  );
  let absolute = resolved;
  try {
    absolute = fs.realpathSync(resolved);
  } catch {
  }
  const root = workspaceRootForPath(input.sessionId, absolute);
  if (!root) throw withPath(pathEscapeDiagnostic(filePath), filePath);
  const relativePath = path.relative(root, absolute).split(path.sep).join("/");

  if (fileEditEngineEnabled()) {
    try {
      const result = await applyEditsWithRust({
        sessionId: input.sessionId,
        workspaceRoot: root,
        path: relativePath,
        edits,
        expectedMtimeMs: read.mtimeMs,
        expectedSize: read.size,
      });
      recordSessionFileDiscovery(input.sessionId, filePath);
      if (result.changed !== false) {
        recordSessionFileMutation(input.sessionId, filePath);
      }
      return engineResult({ filePath, result });
    } catch (error) {
      if (!isFileEditEngineUnavailable(error) || fileEditEngineMode() !== "auto")
        throw error;
      
    }
  }

  if (read.size > MAX_TYPESCRIPT_BYTES)
    throw withPath(
      engineUnavailableDiagnostic(filePath, "file is too large for the TypeScript fallback"),
      filePath,
    );
  const buffer = fs.readFileSync(absolute);
  const stat = fs.statSync(absolute);
  if (stat.mtimeMs !== read.mtimeMs || stat.size !== read.size ||
      compareSessionFileRead(input.sessionId, filePath, buffer) === "changed")
    throw withPath(staleBaselineDiagnostic(filePath), filePath);
  let applied: { contents: Buffer; replacements: number };
  try {
    applied = applyEditsInTypeScript(relativePath, buffer, edits);
  } catch (error) {
    if (error instanceof FileEditError) {
      throw new FileEditError({ ...error.diagnostic, path: filePath });
    }
    throw withPath(engineUnavailableDiagnostic(filePath), filePath);
  }
  const changed = !applied.contents.equals(buffer);
  if (changed) {
    try {
      writeBufferAtomic(absolute, applied.contents, stat.mode);
    } catch (error) {
      throw withPath(ioDiagnostic(filePath, error instanceof Error ? error.message : String(error)), filePath);
    }
    const contents = applied.contents.toString("utf8");
    recordSessionFileMutation(input.sessionId, filePath, contents);
  }
  recordSessionFileDiscovery(input.sessionId, filePath);
  return engineResult({
    filePath,
    result: {
      changed,
      bytes: changed ? applied.contents.length : 0,
      replacements: applied.replacements,
      mode: "typescript",
    },
  });
}


export function editInputPath(args: unknown): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
  const filePath = (args as { file_path?: unknown }).file_path;
  return typeof filePath === "string" && filePath.trim() ? filePath : undefined;
}
