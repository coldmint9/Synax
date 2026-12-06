import { t, type Locale } from "../../shared/lib/i18n";
import type { ToolCallView } from "./buildInterleavedTurns";
import { asRecord, truncateShellOutput, tryParseJson } from "./shellCommandIo";
import { canonicalToolId } from "./toolCallPresentation";








export interface ToolOutputCard {
  kind: "read" | "search" | "glob" | "code";
  headline: string;
  
  text: string;
  
  output?: string | null;
  note: string | null;
  
  path?: string;
}

const READ_TOOLS = new Set(["file.read", "read_file", "read_project_file"]);

const SEARCH_TOOLS = new Set(["rg", "grep.search", "file.search"]);
const GLOB_TOOLS = new Set(["file.glob"]);

const CODE_TOOLS = new Set(["agent.execute", "code.run"]);







export function keepsToolOutputRef(toolId: string): boolean {
  const id = canonicalToolId(toolId);
  return READ_TOOLS.has(id) || SEARCH_TOOLS.has(id) || GLOB_TOOLS.has(id) || CODE_TOOLS.has(id);
}








function resultOf(call: ToolCallView): unknown {
  if (call.outputRef != null) return call.outputRef;
  const parsed = tryParseJson(call.outputSummary);
  return asRecord(parsed) ? parsed : null;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}








function payloadOf(value: unknown): Record<string, unknown> | null {
  const record = asRecord(value);
  if (!record) return null;
  return asRecord(record.result) ?? record;
}


function summaryText(summary: string): string {
  return /^[\s]*[[{]/.test(summary) ? "" : summary.trim();
}


function summaryMember(summary: string, names: readonly string[]): string {
  for (const name of names) {
    const match = new RegExp(`(?:^|[,{])\\s*"${name}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(summary);
    if (!match) continue;
    try {
      return text(JSON.parse(match[1]));
    } catch {
      continue;
    }
  }
  return "";
}


function summaryNumber(summary: string, name: string): number | undefined {
  const match = new RegExp(`(?:^|[,{])\\s*"${name}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(summary);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

interface ReadPayload {
  path: string;
  content: string;
  startLine?: number;
  endLine?: number;
  more: boolean;
}

function readPayload(outputRef: unknown): ReadPayload | null {
  const payload = payloadOf(outputRef);
  if (!payload || typeof payload.path !== "string" || typeof payload.content !== "string")
    return null;
  return {
    path: payload.path,
    content: payload.content,
    startLine: finite(payload.startLine),
    endLine: finite(payload.endLine),
    more: payload.truncated === true || payload.eof === false,
  };
}

interface SearchPayload {
  hits: Array<{ path: string; line: number; preview: string; before: string[]; after: string[] }>;
  scannedFiles?: number;
  partial: boolean;
  status: string;
}

function contextLines(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((line): line is string => typeof line === "string")
    : [];
}

function searchPayload(outputRef: unknown): SearchPayload | null {
  const payload = payloadOf(outputRef);
  if (!payload || !Array.isArray(payload.hits)) return null;
  const hits: SearchPayload["hits"] = [];
  for (const raw of payload.hits) {
    const hit = asRecord(raw);
    if (!hit || typeof hit.path !== "string" || typeof hit.preview !== "string") continue;
    const line = finite(hit.line);
    if (line === undefined) continue;
    hits.push({
      path: hit.path,
      line,
      preview: hit.preview.replace(/\s+/g, " ").trim(),
      before: contextLines(hit.contextBefore),
      after: contextLines(hit.contextAfter),
    });
  }
  return {
    hits,
    scannedFiles: finite(payload.scannedFiles),
    partial: payload.partial === true,
    status: text(payload.status),
  };
}

interface GlobPayload {
  pattern: string;
  files: string[];
  partial: boolean;
}

function globPayload(outputRef: unknown): GlobPayload | null {
  const payload = payloadOf(outputRef);
  if (!payload || !Array.isArray(payload.files)) return null;
  return {
    pattern: text(payload.pattern),
    files: payload.files.filter((file): file is string => typeof file === "string"),
    partial: payload.partial === true,
  };
}








export function searchCommand(inputSummary: string): string {
  const input = asRecord(tryParseJson(inputSummary));
  const query =
    text(input?.query) || text(input?.pattern) || summaryMember(inputSummary, ["query", "pattern"]);
  if (!query) return "";
  const path = text(input?.path) || summaryMember(inputSummary, ["path"]);
  const glob =
    text(input?.filePattern) ||
    text(input?.glob) ||
    summaryMember(inputSummary, ["filePattern", "glob"]);
  const context = finite(input?.contextLines) ?? summaryNumber(inputSummary, "contextLines") ?? 0;
  const parts = ["rg", "-n", quote(query)];
  if (context > 0) parts.push("-C", String(context));
  if (glob) parts.push("-g", quote(glob));
  if (path && path !== ".") parts.push(path);
  return parts.join(" ");
}

function readCard(
  call: ToolCallView,
  result: unknown,
  locale: Locale,
  fallbackHeadline: string,
): ToolOutputCard {
  const payload = readPayload(result);
  const headline = payload?.path || fallbackHeadline;
  const clipped = payload ? truncateShellOutput(payload.content) : null;
  const notes: string[] = [];
  if (payload?.startLine !== undefined && payload.endLine !== undefined) {
    notes.push(
      t(locale, "activityToolReadRange", { start: payload.startLine, end: payload.endLine }),
    );
  }
  if (payload?.more) notes.push(t(locale, "activityToolReadMore"));
  if (clipped?.truncated) {
    notes.push(
      t(locale, "activityToolOutputClipped", {
        shown: clipped.shownLines,
        total: clipped.totalLines,
      }),
    );
  }
  return {
    kind: "read",
    headline,
    path: headline,
    text: clipped?.text || summaryText(call.outputSummary),
    note: notes.join(" · ") || null,
  };
}

function searchCard(
  call: ToolCallView,
  result: unknown,
  locale: Locale,
  fallbackHeadline: string,
): ToolOutputCard {
  const payload = searchPayload(result);
  const headline = searchCommand(call.inputSummary) || fallbackHeadline;
  const lines: string[] = [];
  for (const hit of payload?.hits ?? []) {
    for (const before of hit.before) lines.push(`  ${before}`);
    lines.push(`${hit.path}:${hit.line}: ${hit.preview}`);
    for (const after of hit.after) lines.push(`  ${after}`);
  }
  const clipped = lines.length ? truncateShellOutput(lines.join("\n")) : null;
  const notes: string[] = [];
  if (payload) {
    notes.push(
      t(locale, "activityToolSearchMatches", {
        count: payload.hits.length,
        files: payload.scannedFiles ?? 0,
      }),
    );
  }
  if (clipped?.truncated) {
    notes.push(
      t(locale, "activityToolOutputClipped", {
        shown: clipped.shownLines,
        total: clipped.totalLines,
      }),
    );
  }
  if (payload?.partial) notes.push(t(locale, "activityToolSearchPartial"));
  return {
    kind: "search",
    headline,
    text: clipped?.text || summaryText(call.outputSummary),
    note: notes.join(" · ") || null,
  };
}

function globCard(
  call: ToolCallView,
  result: unknown,
  locale: Locale,
  fallbackHeadline: string,
): ToolOutputCard {
  const payload = globPayload(result);
  const notes: string[] = [];
  if (payload) {
    notes.push(t(locale, "activityToolGlobFiles", { count: payload.files.length }));
    if (payload.partial) notes.push(t(locale, "activityToolSearchPartial"));
  }
  return {
    kind: "glob",
    headline: payload?.pattern || fallbackHeadline,
    text: payload ? payload.files.join("\n") : summaryText(call.outputSummary),
    note: notes.join(" · ") || null,
  };
}

interface CodePayload {
  code: string;
  stdout: string;
  value: unknown;
  error: string;
  truncated: boolean;
  nested: number;
}

function codePayload(call: ToolCallView, result: unknown): CodePayload | null {
  
  const code = text(asRecord(tryParseJson(call.inputSummary))?.code).replace(/^\n+/, "").trimEnd();
  if (!code) return null;
  const payload = payloadOf(result) ?? {};
  return {
    code,
    stdout: text(payload.stdout),
    value: payload.value,
    error: text(payload.error),
    truncated: payload.truncated === true,
    nested: Array.isArray(payload.nestedCalls) ? payload.nestedCalls.length : 0,
  };
}


function programOutput(payload: CodePayload): string {
  if (payload.stdout.trim()) return payload.stdout;
  if (payload.value !== undefined && payload.value !== null) {
    try {
      return JSON.stringify(payload.value, null, 2);
    } catch {
      return String(payload.value);
    }
  }
  return payload.error;
}

function codeCard(call: ToolCallView, result: unknown, locale: Locale): ToolOutputCard | null {
  const payload = codePayload(call, result);
  if (!payload) return null;
  const program = truncateShellOutput(payload.code);
  const output = truncateShellOutput(programOutput(payload));
  const notes: string[] = [];
  if (payload.nested > 0) notes.push(t(locale, "activityToolCodeNested", { count: payload.nested }));
  if (program.truncated)
    notes.push(
      t(locale, "activityToolOutputClipped", {
        shown: program.shownLines,
        total: program.totalLines,
      }),
    );
  return {
    kind: "code",
    headline: "",
    
    path: "program.js",
    text: program.text,
    output: output.text || null,
    note: notes.join(" · ") || null,
  };
}









function shapeCard(
  call: ToolCallView,
  result: unknown,
  locale: Locale,
  fallbackHeadline: string,
): ToolOutputCard | null {
  const payload = payloadOf(result);
  if (!payload) return null;
  if (typeof payload.path === "string" && typeof payload.content === "string")
    return readCard(call, result, locale, fallbackHeadline);
  if (Array.isArray(payload.hits))
    return searchCard(call, result, locale, fallbackHeadline);
  if (typeof payload.pattern === "string" && Array.isArray(payload.files))
    return globCard(call, result, locale, fallbackHeadline);
  if (typeof asRecord(tryParseJson(call.inputSummary))?.code === "string")
    return codeCard(call, result, locale);
  return null;
}








export function toolOutputCard(
  call: ToolCallView,
  locale: Locale,
  fallbackHeadline: string,
): ToolOutputCard | null {
  const toolId = canonicalToolId(call.toolId);
  const result = resultOf(call);
  const card = READ_TOOLS.has(toolId)
    ? readCard(call, result, locale, fallbackHeadline)
    : SEARCH_TOOLS.has(toolId)
      ? searchCard(call, result, locale, fallbackHeadline)
      : GLOB_TOOLS.has(toolId)
        ? globCard(call, result, locale, fallbackHeadline)
        : CODE_TOOLS.has(toolId)
          ? codeCard(call, result, locale)
          : shapeCard(call, result, locale, fallbackHeadline);
  if (!card) return null;
  return card.headline || card.text || card.note ? card : null;
}
