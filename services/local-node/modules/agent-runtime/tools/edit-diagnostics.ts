









const MAX_EXCERPT_LENGTH = 180;
const MAX_CANDIDATES = 8;

export type FileEditCode =
  | "EDIT_OLD_STRING_EMPTY"
  | "EDIT_NO_OP"
  | "EDIT_NOT_FOUND"
  | "EDIT_NOT_UNIQUE"
  | "EDIT_STALE_BASELINE"
  | "EDIT_FILE_NOT_READ"
  | "EDIT_FILE_NOT_FOUND"
  | "EDIT_PATH_ESCAPE"
  | "EDIT_BINARY_UNSUPPORTED"
  | "EDIT_TOO_LARGE"
  | "EDIT_ENGINE_UNAVAILABLE"
  | "EDIT_IO_ERROR";

export interface FileEditDiagnostic {
  error: true;
  code: FileEditCode;
  message: string;
  
  applied: false;
  path?: string;
  
  editIndex?: number;
  
  occurrences?: number;
  
  candidateLines?: number[];
  
  actualExcerpt?: string;
  recovery?: string;
}

export class FileEditError extends Error {
  readonly diagnostic: FileEditDiagnostic;

  constructor(diagnostic: FileEditDiagnostic) {
    super(diagnostic.message);
    this.name = "FileEditError";
    this.diagnostic = diagnostic;
  }
}

function excerpt(value: string): string {
  const normalized = value.replace(/\r\n/g, "\n");
  return normalized.length <= MAX_EXCERPT_LENGTH
    ? normalized
    : `${normalized.slice(0, MAX_EXCERPT_LENGTH).trimEnd()} … (truncated)`;
}

function diagnostic(
  code: FileEditCode,
  message: string,
  extra: Omit<FileEditDiagnostic, "error" | "code" | "message" | "applied"> = {},
): FileEditDiagnostic {
  return { error: true, code, message, applied: false, ...extra };
}

export function editFailureSummary(value: FileEditDiagnostic): string {
  const location = value.editIndex === undefined ? "" : ` (edit ${value.editIndex + 1})`;
  return `Edit failed${location}: ${value.code}: ${value.message}`;
}

export function oldStringEmptyDiagnostic(path: string, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_OLD_STRING_EMPTY",
    "old_string must contain the exact text to replace.",
    { path, editIndex, recovery: "Call file.read, copy the current source text into old_string, and send the call again." },
  );
}

export function noOpDiagnostic(path: string, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_NO_OP",
    "old_string and new_string are identical, so the edit would change nothing.",
    { path, editIndex, recovery: "Change new_string to the intended replacement, or skip the call if no change is needed." },
  );
}

export function notFoundDiagnostic(input: {
  path: string;
  editIndex?: number;
  oldString: string;
  newString: string;
  source: string;
}): FileEditDiagnostic {
  const alreadyPresent = input.newString.length > 0 && input.source.includes(
    input.newString.replace(/\r\n/g, "\n"),
  );
  return diagnostic(
    "EDIT_NOT_FOUND",
    `old_string was not found in ${input.path}${input.editIndex === undefined ? "" : ` (edit ${input.editIndex + 1})`}.`,
    {
      path: input.path,
      editIndex: input.editIndex,
      actualExcerpt: excerpt(input.source),
      recovery: alreadyPresent
        ? "new_string already appears in the file; the edit may already be applied. Call file.read, then do not retry unchanged."
        : "Call file.read again and copy old_string exactly, including indentation and line endings; do not retry unchanged.",
    },
  );
}

export function notUniqueDiagnostic(input: {
  path: string;
  editIndex?: number;
  occurrences: number;
  candidateLines: readonly number[];
  source: string;
}): FileEditDiagnostic {
  return diagnostic(
    "EDIT_NOT_UNIQUE",
    `old_string occurs ${input.occurrences >= 2 ? "multiple" : "more than once"} times in ${input.path}${input.editIndex === undefined ? "" : ` (edit ${input.editIndex + 1})`}.`,
    {
      path: input.path,
      editIndex: input.editIndex,
      occurrences: input.occurrences,
      candidateLines: [...input.candidateLines].slice(0, MAX_CANDIDATES),
      actualExcerpt: excerpt(input.source),
      recovery: "Add surrounding lines until old_string occurs once, or set replace_all when every occurrence should change. The tool never picks one match.",
    },
  );
}

export function staleBaselineDiagnostic(path: string, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_STALE_BASELINE",
    `File ${path} changed on disk since it was last read.`,
    { path, editIndex, recovery: "Call file.read again, rebuild old_string from the current text, and send the call again." },
  );
}

export function fileNotReadDiagnostic(path: string, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_FILE_NOT_READ",
    `File ${path} has not been read in this session.`,
    { path, editIndex, recovery: "Call file.read first and copy old_string from the returned content." },
  );
}

export function fileNotFoundDiagnostic(path: string, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_FILE_NOT_FOUND",
    `File ${path} does not exist.`,
    { path, editIndex, recovery: "Use file.write to create a new file, or correct file_path." },
  );
}

export function pathEscapeDiagnostic(path: string, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_PATH_ESCAPE",
    `Path ${path} is outside the session workspace.`,
    { path, editIndex, recovery: "Use a path inside a workspace directory; no file was written." },
  );
}

export function binaryDiagnostic(path: string, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_BINARY_UNSUPPORTED",
    `File ${path} is not valid UTF-8 text.`,
    { path, editIndex, recovery: "Binary files cannot be edited as text; use the appropriate binary workflow." },
  );
}

export function tooLargeDiagnostic(path: string, limit: number, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_TOO_LARGE",
    `File ${path} exceeds the editable size limit (${limit} bytes).`,
    { path, editIndex, recovery: "Split the change into smaller files or use file.generate." },
  );
}

export function engineUnavailableDiagnostic(path: string, detail?: string, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_ENGINE_UNAVAILABLE",
    `The file edit engine is unavailable${detail ? `: ${detail}` : ""}.`,
    { path, editIndex, recovery: "Restart the runtime sidecar, or retry when the runtime is available." },
  );
}

export function ioDiagnostic(path: string, detail: string, editIndex?: number): FileEditDiagnostic {
  return diagnostic(
    "EDIT_IO_ERROR",
    `Failed to edit ${path}: ${detail}`,
    { path, editIndex, recovery: "Check that the file is writable and retry; no partial write was applied." },
  );
}
