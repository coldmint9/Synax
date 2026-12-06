import * as z from "zod/v4";
import type { RegisteredTool } from "../contracts.js";
import {
  ensureSessionFileReadable,
  recordSessionFileRead,
} from "../read-tracker.js";
import { resolveWorkspacePath, toWorkspaceRelative } from "./workspace.js";
import { readFilePage } from "./file-read-page.js";
import { readPathMissResult } from "./read-path-probe.js";

const MAX_READ_BYTES = 64_000;

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".ico",
  ".webp",
  ".svg",
  ".mp3",
  ".mp4",
  ".wav",
  ".avi",
  ".mov",
  ".mkv",
  ".flac",
  ".zip",
  ".tar",
  ".gz",
  ".bz2",
  ".7z",
  ".rar",
  ".xz",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".o",
  ".a",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".sqlite",
  ".db",
  ".lock",
]);

function isBinaryPath(filePath: string): boolean {
  const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

export const fileReadTool: RegisteredTool = {
  id: "file.read",
  label: "Read File",
  description:
    "Read a bounded UTF-8 page from an existing text file. Exact existing paths are accepted even when discovery state is cold; missing guessed paths return close workspace matches. Rejects directories and binary files. Large files return nextByteOffset or nextStartLine with revision for safe continuation. Use rg first when you do not know the exact path; use media.read for images, audio, video or documents.",
  category: "read",
  mutability: "read",
  resumeBehavior: "auto",
  internalGate: "none",
  progressiveDetails:
    "Accepts { path, maxBytes?, byteOffset?, expectedRevision?, startLine?, lineCount? }. Pick one paging mode per call: a line page (startLine, optional lineCount, default 40 and cap 1000) or a byte page (byteOffset with expectedRevision). A line page needs no byteOffset and no expectedRevision; lineCount alone starts at line 1. Line pages report startLine/endLine/lineCount/lineComplete and nextStartLine, so the next line page is just nextStartLine; a false lineComplete marks a partial last line that must be finished through the byteOffset/nextByteOffset pair that page reports and cannot be copied into a patch yet. Line lookup scans at most 16 MiB; use byte pagination beyond that. Byte pages report byteOffset/nextByteOffset; maxBytes is a requested page size with an effective cap of 64000. content contains only file text. Pages preserve UTF-8 boundaries; maxBytes values below 4 use an effective budget of 4 to guarantee progress. Byte-page I/O is bounded to the page plus a small binary sample; line mode additionally scans the bounded prefix.",
  inputSchema: z.object({
    path: z.string().min(1).describe("Existing file path relative to cwd, or an absolute path in any workspace directory. External paths may require approval."),
    maxBytes: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(`Requested bytes per page (default ${MAX_READ_BYTES}; effective range 4–${MAX_READ_BYTES}). Larger requests are bounded, not rejected.`),
    byteOffset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Byte offset for a later byte page; use the previous byte page's nextByteOffset. Leave it out on line pages: a leftover 0 is ignored, a non-zero value is rejected."),
    startLine: z.number().int().positive().optional()
      .describe("1-based first line for a line page; continue it with nextStartLine, so no byteOffset or expectedRevision is needed."),
    lineCount: z.number().int().positive().optional()
      .describe("Requested lines; without startLine it counts from line 1 (default 40, effective cap 1000); maxBytes still bounds the returned content."),
    expectedRevision: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe("Revision returned by the previous page; required when byteOffset is non-zero so changed files are rejected."),
  }).superRefine((value, context) => {
    
    if (value.startLine !== undefined && value.byteOffset !== undefined && value.byteOffset > 0)
      context.addIssue({ code: "custom", path: ["byteOffset"], message: "Cannot combine startLine with a non-zero byteOffset." });
    if (value.byteOffset !== undefined && value.byteOffset > 0 && !value.expectedRevision) {
      context.addIssue({ code: "custom", path: ["expectedRevision"], message: "Required when byteOffset is non-zero." });
    }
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
    const args = input.args as {
      path?: string;
      maxBytes?: number;
      byteOffset?: number;
      expectedRevision?: string;
      startLine?: number;
      lineCount?: number;
    };
    if (!args?.path) throw new Error("path is required.");
    const lineStart = args.startLine ?? (args.lineCount === undefined ? undefined : 1);
    const byteOffset = args.byteOffset ?? 0;
    
    if (lineStart !== undefined && byteOffset > 0)
      throw new Error("Page by lines (startLine, lineCount) or by bytes (byteOffset, expectedRevision), not both; drop byteOffset here.");
    if (byteOffset > 0 && !args.expectedRevision) {
      throw new Error("expectedRevision is required when byteOffset is non-zero. Use the revision returned by the previous file.read page.");
    }
    const miss = ensureSessionFileReadable(input.sessionId, args.path);
    if (miss) return readPathMissResult(miss);
    const filePath = resolveWorkspacePath(args.path, input.sessionId);
    if (isBinaryPath(filePath)) {
      throw new Error(
        `Refused: "${args.path}" appears to be a binary file. file.read only supports text files.`,
      );
    }

    const effectiveMaxBytes = Math.min(Math.max(args.maxBytes ?? MAX_READ_BYTES, 4), MAX_READ_BYTES);
    const effectiveLineCount = lineStart === undefined ? undefined : Math.min(args.lineCount ?? 40, 1000);
    const page = await readFilePage(filePath, byteOffset, effectiveMaxBytes, args.expectedRevision,
      lineStart === undefined ? undefined : { startLine: lineStart, lineCount: effectiveLineCount! });
    const relPath = toWorkspaceRelative(filePath, input.sessionId);
    
    const completeRead = page.byteOffset === 0 && page.eof;
    recordSessionFileRead(input.sessionId, relPath, completeRead ? page.bytes : undefined, page.stat);
    const truncated = !page.eof;
    
    const linePage = page.startLine !== undefined;
    const byteCursor = !linePage || page.lineComplete === false;
    const lastLine = page.endLine ?? page.startLine;

    return {
      result: {
        path: relPath,
        content: page.content,
        truncated,
        totalBytes: page.stat.size,
        ...(byteCursor ? {
          byteOffset: page.byteOffset,
          nextByteOffset: page.eof ? null : page.byteOffset + page.bytes.length,
        } : {}),
        ...(linePage ? {
          startLine: page.startLine, endLine: page.endLine, lineCount: page.lineCount,
          lineComplete: page.lineComplete, effectiveLineCount,
          nextStartLine: page.eof || lastLine === undefined ? null : lastLine + 1,
        } : {}),
        eof: page.eof,
        bytesRead: page.bytes.length,
        revision: page.revision,
        effectiveMaxBytes,
      },
      displaySummary: linePage
        ? `Read lines ${page.startLine}–${page.endLine} of ${relPath}${page.lineComplete ? "" : " (last line is partial)"}${truncated ? " (more lines available)" : ""}.`
        : `Read ${page.bytes.length} bytes at offset ${page.byteOffset} of ${page.stat.size} from ${relPath}${truncated ? " (more pages available)" : ""}.`,
      artifacts: [
        {
          kind: "evidence",
          title: "File read",
          summary: `Read ${relPath}.`,
          risk: "low",
        },
      ],
    };
  },
};
