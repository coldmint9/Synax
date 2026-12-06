import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import * as z from "zod/v4";
import type { RegisteredTool } from "../contracts.js";
import {
  assertSessionFileReadForWrite,
  recordSessionFileDiscovery,
  recordSessionFileMutation,
} from "../read-tracker.js";
import { DATA_ROOT } from "../../../infrastructure/runtime/env.js";
import { assertAllowedWorkspaceWrite, sessionProcessScratchDir } from "../process-scratch.js";
import { resolveWorkspacePath, sessionWorkspaceDirectories, toWorkspaceRelative } from "./workspace.js";

export const fileWriteTool: RegisteredTool = {
  id: "file.write",
  label: "Write File",
  description:
    "Write full text content to a workspace file, creating parent directories when needed. Prefer editing existing files over creating new ones. Intermediate acceptance, visual-check, verification screenshots and other throwaway process files must be written under the session processScratch directory from the runtime environment, not in the workspace.",
  category: "write",
  internalGate: "write",
  mutability: "write",
  resumeBehavior: "wait_permission",
  progressiveDetails:
    "Accepts { path: string, content: string }. Reading the file first is recommended but not required: file.write reads it automatically when this session has not, and flags the overwrite. A file changed on disk since this session read it must be read again before writing. content replaces the entire file and may be empty. Avoid creating docs or README files unless explicitly requested.",
  inputSchema: z.object({
    path: z.string().min(1).describe("File path relative to cwd, or an absolute path in any workspace directory. External writes may require approval; specialist writes must use safe relative paths within writeScope."),
    content: z.string().describe("Complete text content to write."),
  }),
  getPattern(args) {
    return typeof args === "object" &&
      args &&
      "path" in args &&
      typeof (args as { path?: unknown }).path === "string"
      ? (args as { path: string }).path
      : undefined;
  },
  async execute(input) {
    const args = input.args as { path?: string; content?: string };
    if (!args?.path) throw new Error("path is required.");
    if (typeof args.content !== "string")
      throw new Error("content must be a string.");
    const implicitRead = assertSessionFileReadForWrite(
      input.sessionId,
      args.path,
    );
    const filePath = resolveWorkspacePath(args.path, input.sessionId);
    assertAllowedWorkspaceWrite(
      filePath,
      sessionWorkspaceDirectories(input.sessionId),
      sessionProcessScratchDir(DATA_ROOT, input.sessionId),
    );
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, args.content, "utf8");
    recordSessionFileDiscovery(input.sessionId, filePath);
    
    recordSessionFileMutation(input.sessionId, filePath, args.content);
    const relativePath = toWorkspaceRelative(filePath, input.sessionId);
    const bytes = Buffer.byteLength(args.content, "utf8");
    return {
      result: {
        path: relativePath,
        bytes,
        ...(implicitRead ? { implicitRead: true } : {}),
      },
      displaySummary: implicitRead
        ? `Wrote ${bytes} bytes to ${relativePath} (overwrote content this session had not read).`
        : `Wrote ${bytes} bytes to ${relativePath}.`,
      artifacts: [
        {
          kind: "decision",
          title: "File write",
          summary: `Updated ${relativePath}.`,
          risk: "medium",
        },
      ],
    };
  },
};
