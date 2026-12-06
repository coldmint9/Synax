








import { RuntimeSidecarClient, RuntimeSidecarError, RuntimeSidecarTransportError } from "./sidecar-client.js";
import { FileEditError, type FileEditCode, type FileEditDiagnostic } from "../tools/edit-diagnostics.js";
import type { ExactEdit } from "../tools/edit-types.js";

export type FileEditEngineMode = "auto" | "rust" | "typescript" | "disabled";

let connection: { socketPath: string; token: string; client: RuntimeSidecarClient } | undefined;

export function fileEditEngineMode(): FileEditEngineMode {
  const value = process.env.SYNAX_FILE_EDIT_ENGINE?.trim().toLowerCase();
  if (value === "rust" || value === "typescript" || value === "disabled") return value;
  return "auto";
}

export function fileEditEngineEnabled(): boolean {
  const mode = fileEditEngineMode();
  if (mode === "typescript" || mode === "disabled") return false;
  return Boolean(process.env.SYNAX_RUNTIME_SIDECAR_SOCKET && process.env.SYNAX_RUNTIME_SIDECAR_TOKEN);
}

function client(): RuntimeSidecarClient | undefined {
  if (!fileEditEngineEnabled()) return undefined;
  const socketPath = process.env.SYNAX_RUNTIME_SIDECAR_SOCKET;
  const token = process.env.SYNAX_RUNTIME_SIDECAR_TOKEN;
  if (!socketPath || !token) return undefined;
  if (!connection || connection.socketPath !== socketPath || connection.token !== token) {
    connection?.client.close();
    connection = { socketPath, token, client: new RuntimeSidecarClient({ socketPath, token }) };
  }
  return connection.client;
}

export function fileEditEngineReady(): boolean {
  if (fileEditEngineMode() === "typescript") return true;
  return fileEditEngineEnabled();
}

export function closeFileEditEngine(): void {
  connection?.client.close();
  connection = undefined;
}

export class FileEditEngineUnavailableError extends Error {
  readonly code = "EDIT_ENGINE_UNAVAILABLE";
  constructor(message = "Rust file.edit engine is unavailable.") {
    super(message);
    this.name = "FileEditEngineUnavailableError";
  }
}

const EDIT_CODES: ReadonlySet<string> = new Set<FileEditCode>([
  "EDIT_OLD_STRING_EMPTY",
  "EDIT_NO_OP",
  "EDIT_NOT_FOUND",
  "EDIT_NOT_UNIQUE",
  "EDIT_STALE_BASELINE",
  "EDIT_FILE_NOT_READ",
  "EDIT_FILE_NOT_FOUND",
  "EDIT_PATH_ESCAPE",
  "EDIT_BINARY_UNSUPPORTED",
  "EDIT_TOO_LARGE",
  "EDIT_ENGINE_UNAVAILABLE",
  "EDIT_IO_ERROR",
]);


function editErrorFromRust(error: RuntimeSidecarError): FileEditError {
  const code = EDIT_CODES.has(error.code) ? error.code as FileEditCode : "EDIT_IO_ERROR";
  let detail: Partial<FileEditDiagnostic> = {};
  try {
    const parsed = JSON.parse(error.message) as Partial<FileEditDiagnostic>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) detail = parsed;
  } catch {
  }
  const message = typeof detail.message === "string" ? detail.message : error.message;
  return new FileEditError({
    error: true,
    code,
    message,
    applied: false,
    ...detail,
  });
}

export async function applyEditsWithRust(input: {
  sessionId: string;
  workspaceRoot: string;
  path: string;
  edits: readonly ExactEdit[];
  expectedMtimeMs: number;
  expectedSize: number;
}): Promise<Record<string, unknown>> {
  const sidecar = client();
  if (!sidecar) throw new FileEditEngineUnavailableError();
  try {
    const bytes = await sidecar.fileEditCommand("apply", {
      workspaceRoot: input.workspaceRoot,
      path: input.path,
      edits: input.edits.map((edit) => ({
        oldString: edit.oldString,
        newString: edit.newString,
        replaceAll: edit.replaceAll,
      })),
      expectedMtimeMs: input.expectedMtimeMs,
      expectedSize: input.expectedSize,
    }, input.sessionId);
    const state = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
    if (!state || typeof state !== "object" || Array.isArray(state))
      throw new Error("Rust file.edit engine returned an invalid result.");
    return state as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RuntimeSidecarError) throw editErrorFromRust(error);
    if (error instanceof RuntimeSidecarTransportError) throw error;
    throw new FileEditEngineUnavailableError(error instanceof Error ? error.message : String(error));
  }
}

export function isFileEditEngineUnavailable(error: unknown): boolean {
  return error instanceof FileEditEngineUnavailableError ||
    (error instanceof RuntimeSidecarTransportError && /file_edit|sidecar|connected|capabilit/i.test(error.message));
}
