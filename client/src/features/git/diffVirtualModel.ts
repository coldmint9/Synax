import type { CommitDiffLine, CommitFileDiff } from "./commitDiff";


export const DIFF_LINE_HEIGHT = 18;
export const DIFF_FILE_HEAD_HEIGHT = 36;
export const DIFF_EMPTY_HEIGHT = 96;
export const DIFF_FILE_GAP = 8;
export const DIFF_VIEWPORT_FALLBACK = 640;
export const DIFF_GUTTER_WIDTH = 93;
export const DIFF_CHAR_WIDTH = 7;

const HIDDEN_META = /^(diff --git |index |--- |\+\+\+ |old mode |new mode |\\ No newline)/;

export function isRenderedDiffLine(line: CommitDiffLine): boolean {
  if (line.kind !== "meta") return true;
  return Boolean(line.text) && !HIDDEN_META.test(line.text);
}

function emptyFileMessage(binary: boolean, hasLines: boolean): string | null {
  if (binary) return "二进制文件，没有可显示的文本差异";
  return hasLines ? null : "没有文本差异";
}

export function emptyDiffMessage(file: CommitFileDiff): string | null {
  return emptyFileMessage(file.binary, !file.binary && file.lines.some(isRenderedDiffLine));
}

export type DiffVirtualRow =
  | { kind: "file"; key: string; path: string; file: CommitFileDiff }
  | { kind: "line"; key: string; path: string; line: CommitDiffLine }
  | { kind: "empty"; key: string; path: string; message: string };

interface FileSpan {
  file: CommitFileDiff;
  path: string;
  collapsed: boolean;
  emptyMessage: string | null;
  lines: readonly CommitDiffLine[];
  
  rowStart: number;
  rowCount: number;
  
  offset: number;
}

export interface DiffVirtualModel {
  count: number;
  totalHeight: number;
  minWidth: number;
  headers: boolean;
  offsetOf(index: number): number;
  heightOf(index: number): number;
  indexOfOffset(offset: number): number;
  rowAt(index: number): DiffVirtualRow;
  rowStartOfPath(path: string): number;
  fileAtRow(index: number): CommitFileDiff | undefined;
}

export function buildDiffVirtualModel(
  files: readonly CommitFileDiff[],
  collapsed: ReadonlySet<string>,
  { headers }: { headers: boolean },
): DiffVirtualModel {
  const spans: FileSpan[] = [];
  let rowStart = 0;
  let offset = 0;
  let maxLineChars = 0;
  const headRows = Number(headers);
  const headHeight = headers ? DIFF_FILE_HEAD_HEIGHT : 0;
  for (const file of files) {
    const isCollapsed = headers && collapsed.has(file.path);
    const lines: CommitDiffLine[] = [];
    if (!file.binary) {
      for (const line of file.lines) {
        if (!isRenderedDiffLine(line)) continue;
        maxLineChars = Math.max(maxLineChars, line.text.length);
        if (!isCollapsed) lines.push(line);
      }
    }
    const emptyMessage = isCollapsed ? null : emptyFileMessage(file.binary, lines.length > 0);
    const bodyRows = emptyMessage ? 1 : lines.length;
    const rowCount = headRows + bodyRows;
    const bodyHeight = emptyMessage ? DIFF_EMPTY_HEIGHT : lines.length * DIFF_LINE_HEIGHT;
    spans.push({
      file,
      path: file.path,
      collapsed: isCollapsed,
      emptyMessage,
      lines,
      rowStart,
      rowCount,
      offset,
    });
    rowStart += rowCount;
    offset += headHeight + bodyHeight + (bodyRows ? DIFF_FILE_GAP : 0);
  }

  const count = rowStart;
  const totalHeight = offset;
  const minWidth = DIFF_GUTTER_WIDTH + maxLineChars * DIFF_CHAR_WIDTH;

  const spanAt = (key: "rowStart" | "offset", value: number): FileSpan => {
    let low = 0;
    let high = spans.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (spans[middle][key] <= value) low = middle;
      else high = middle - 1;
    }
    return spans[low];
  };

  const offsetOf = (index: number): number => {
    if (count <= 0) return 0;
    if (index >= count) return totalHeight;
    if (index <= 0) return 0;
    const span = spanAt("rowStart", index);
    const local = index - span.rowStart;
    if (headers && local <= 0) return span.offset;
    const line = span.emptyMessage ? 0 : local - headRows;
    return span.offset + headHeight + line * DIFF_LINE_HEIGHT;
  };

  const heightOf = (index: number): number => {
    if (count <= 0) return 0;
    const span = spanAt("rowStart", index);
    const local = index - span.rowStart;
    const isLast = local === span.rowCount - 1;
    const gap = !span.collapsed && isLast ? DIFF_FILE_GAP : 0;
    if (headers && local === 0) return DIFF_FILE_HEAD_HEIGHT;
    if (span.emptyMessage) return DIFF_EMPTY_HEIGHT + gap;
    return DIFF_LINE_HEIGHT + gap;
  };

  const indexOfOffset = (y: number): number => {
    if (count <= 0) return 0;
    const target = Math.max(0, Math.min(y, Math.max(0, totalHeight - 1)));
    const span = spanAt("offset", target);
    const localY = target - span.offset;
    if (localY < headHeight || span.collapsed) return span.rowStart;
    const bodyStart = span.rowStart + headRows;
    if (span.emptyMessage) return bodyStart;
    const line = Math.floor((localY - headHeight) / DIFF_LINE_HEIGHT);
    return bodyStart + Math.max(0, Math.min(span.lines.length - 1, line));
  };

  const rowAt = (index: number): DiffVirtualRow => {
    const span = spanAt("rowStart", index);
    const local = index - span.rowStart;
    if (headers && local === 0) {
      return { kind: "file", key: `file:${span.path}`, path: span.path, file: span.file };
    }
    if (span.emptyMessage) {
      return { kind: "empty", key: `empty:${span.path}`, path: span.path, message: span.emptyMessage };
    }
    const lineIndex = headers ? local - 1 : local;
    const line = span.lines[lineIndex] ?? span.lines[0];
    return {
      kind: "line",
      key: `line:${span.path}:${lineIndex}`,
      path: span.path,
      line,
    };
  };

  const rowStartOfPath = (path: string): number => {
    const span = spans.find((item) => item.path === path);
    return span?.rowStart ?? -1;
  };

  const fileAtRow = (index: number): CommitFileDiff | undefined => {
    if (count <= 0 || index < 0 || index >= count) return undefined;
    return spanAt("rowStart", index)?.file;
  };

  return {
    count,
    totalHeight,
    minWidth,
    headers,
    offsetOf,
    heightOf,
    indexOfOffset,
    rowAt,
    rowStartOfPath,
    fileAtRow,
  };
}
