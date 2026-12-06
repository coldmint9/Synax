








export interface SaveTextFileRequest {
  suggestedName: string;
  contents: string;
  filters?: SaveTextFileFilter[];
}

export interface SaveTextFileFilter {
  name: string;
  extensions: string[];
}

export interface SaveTextFileDialogs {
  showSaveDialog(
    options: SaveTextFileDialogOptions,
  ): Promise<{ canceled: boolean; filePath?: string }>;
  showSaveDialogWithParent?(
    parent: unknown,
    options: SaveTextFileDialogOptions,
  ): Promise<{ canceled: boolean; filePath?: string }>;
}

export interface SaveTextFileDialogOptions {
  title: string;
  defaultPath: string;
  filters: SaveTextFileFilter[];
}

export interface SaveTextFileHost {
  dialogs: SaveTextFileDialogs;
  writeFile(path: string, contents: string): Promise<void>;
  
  parent?: unknown;
}

export interface SaveTextFileResult {
  canceled: boolean;
  filePath?: string;
}


export const MAX_SAVE_BYTES = 8 * 1024 * 1024;
const DEFAULT_FILTERS: SaveTextFileFilter[] = [
  { name: "HTML", extensions: ["html", "htm"] },
];

export function safeFileName(value: string, fallback = "export"): string {
  const base = value.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    
    .replace(/[\u0000-\u001f<>:"|?*]+/g, "-")
    .replace(/^[.\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || fallback).slice(0, 180);
}


export function normalizeSaveTextRequest(
  value: unknown,
): SaveTextFileRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.suggestedName !== "string") return null;
  if (typeof record.contents !== "string") return null;
  const suggestedName = safeFileName(record.suggestedName);
  const contents = record.contents;
  if (!contents.trim()) return null;
  if (new TextEncoder().encode(contents).length > MAX_SAVE_BYTES) return null;
  const filters = Array.isArray(record.filters)
    ? record.filters.filter(
        (filter): filter is SaveTextFileFilter =>
          !!filter &&
          typeof filter === "object" &&
          typeof (filter as Record<string, unknown>).name === "string" &&
          Array.isArray((filter as Record<string, unknown>).extensions) &&
          ((filter as Record<string, unknown>).extensions as unknown[]).every(
            (extension) => typeof extension === "string" && extension.length > 0,
          ),
      )
    : [];
  return {
    suggestedName,
    contents,
    filters: filters.length ? filters : DEFAULT_FILTERS,
  };
}

export async function saveTextFile(
  request: SaveTextFileRequest,
  host: SaveTextFileHost,
): Promise<SaveTextFileResult> {
  const options: SaveTextFileDialogOptions = {
    title: "导出可视化",
    defaultPath: request.suggestedName,
    filters: request.filters ?? DEFAULT_FILTERS,
  };
  const result = host.parent && host.dialogs.showSaveDialogWithParent
    ? await host.dialogs.showSaveDialogWithParent(host.parent, options)
    : await host.dialogs.showSaveDialog(options);
  if (result.canceled || !result.filePath) return { canceled: true };
  await host.writeFile(result.filePath, request.contents);
  return { canceled: false, filePath: result.filePath };
}
