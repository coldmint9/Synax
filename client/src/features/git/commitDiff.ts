







export type CommitDiffLineKind = "meta" | "hunk" | "context" | "add" | "del";

export interface CommitDiffLine {
  kind: CommitDiffLineKind;
  
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface CommitFileDiff {
  path: string;
  previousPath?: string;
  
  status: string;
  additions: number;
  deletions: number;
  binary: boolean;
  lines: CommitDiffLine[];
}

export interface CommitDiffSummary {
  files: number;
  additions: number;
  deletions: number;
  binary: number;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;


function decodeGitPath(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) return value;
  const body = value.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char !== "\\") {
      bytes.push(...encoder.encode(char));
      continue;
    }
    const next = body[index + 1];
    if (next && /[0-7]/.test(next)) {
      bytes.push(Number.parseInt(body.slice(index + 1, index + 4), 8));
      index += 3;
      continue;
    }
    const escapes: Record<string, number> = {
      a: 7,
      b: 8,
      f: 12,
      n: 10,
      r: 13,
      t: 9,
      v: 11,
      '"': 34,
      "\\": 92,
    };
    bytes.push(escapes[next] ?? next?.charCodeAt(0) ?? 92);
    index += 1;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function stripPathPrefix(value: string): string | null {
  const token = value.split("\t")[0]?.trim();
  if (!token || token === "/dev/null") return null;
  const decoded = decodeGitPath(token);
  return decoded.replace(/^[ab]\//, "");
}

interface SectionPaths {
  oldPath?: string;
  newPath?: string;
  explicitPath?: string;
  renameFrom?: string;
  copyFrom?: string;
}

function pathsFromDiffHeader(line: string): SectionPaths {
  const rest = line.slice("diff --git ".length);
  const quoted = rest.match(/^("(?:\\.|[^"\\])*")\s+("(?:\\.|[^"\\])*")$/);
  if (quoted) {
    return {
      oldPath: stripPathPrefix(quoted[1]) ?? undefined,
      newPath: stripPathPrefix(quoted[2]) ?? undefined,
    };
  }
  const separator = rest.lastIndexOf(" b/");
  if (separator > 0) {
    return {
      oldPath: stripPathPrefix(rest.slice(0, separator)) ?? undefined,
      newPath: stripPathPrefix(rest.slice(separator + 1)) ?? undefined,
    };
  }
  return {};
}

function normalizeStatus(status: string): string {
  return status.trim().slice(0, 1).toUpperCase() || "M";
}

function parseSection(lines: string[]): CommitFileDiff | null {
  const paths: SectionPaths = {};
  let status = "";
  let binary = false;
  let inHunk = false;
  let oldNumber = 0;
  let newNumber = 0;
  let additions = 0;
  let deletions = 0;
  const diffLines: CommitDiffLine[] = [];

  for (const raw of lines) {
    if (raw.startsWith("diff --git ")) {
      Object.assign(paths, pathsFromDiffHeader(raw));
      diffLines.push({ kind: "meta", text: raw });
      continue;
    }
    if (raw.startsWith("@@")) {
      const match = raw.match(HUNK_HEADER);
      if (match) {
        oldNumber = Number(match[1]);
        newNumber = Number(match[3]);
        inHunk = true;
      }
      diffLines.push({ kind: "hunk", text: raw });
      continue;
    }
    if (!inHunk) {
      if (raw.startsWith("--- ")) {
        paths.oldPath = stripPathPrefix(raw.slice(4)) ?? undefined;
        diffLines.push({ kind: "meta", text: raw });
        continue;
      }
      if (raw.startsWith("+++ ")) {
        paths.newPath = stripPathPrefix(raw.slice(4)) ?? undefined;
        diffLines.push({ kind: "meta", text: raw });
        continue;
      }
      if (raw.startsWith("rename from ")) {
        paths.renameFrom = decodeGitPath(raw.slice("rename from ".length));
        status ||= "R";
      } else if (raw.startsWith("rename to ")) {
        paths.explicitPath = decodeGitPath(raw.slice("rename to ".length));
        status ||= "R";
      } else if (raw.startsWith("copy from ")) {
        paths.copyFrom = decodeGitPath(raw.slice("copy from ".length));
        status ||= "C";
      } else if (raw.startsWith("copy to ")) {
        paths.explicitPath = decodeGitPath(raw.slice("copy to ".length));
        status ||= "C";
      } else if (raw.startsWith("new file mode ")) {
        status ||= "A";
      } else if (raw.startsWith("deleted file mode ")) {
        status ||= "D";
      } else if (raw.startsWith("Binary files ") || raw === "GIT binary patch") {
        binary = true;
      }
      diffLines.push({ kind: "meta", text: raw });
      continue;
    }

    if (raw.startsWith("\\")) {
      diffLines.push({ kind: "meta", text: raw });
      continue;
    }
    const marker = raw.slice(0, 1);
    const text = raw.slice(1);
    if (marker === "+") {
      additions += 1;
      diffLines.push({ kind: "add", text, newLine: newNumber });
      newNumber += 1;
    } else if (marker === "-") {
      deletions += 1;
      diffLines.push({ kind: "del", text, oldLine: oldNumber });
      oldNumber += 1;
    } else if (marker === " ") {
      diffLines.push({
        kind: "context",
        text,
        oldLine: oldNumber,
        newLine: newNumber,
      });
      oldNumber += 1;
      newNumber += 1;
    } else {
      diffLines.push({ kind: "meta", text: raw });
    }
  }

  const path =
    paths.newPath ??
    paths.explicitPath ??
    paths.oldPath ??
    paths.renameFrom ??
    paths.copyFrom;
  if (!path) return null;

  if (!status) {
    if (paths.oldPath === undefined && paths.newPath !== undefined) status = "A";
    else if (paths.newPath === undefined && paths.oldPath !== undefined) status = "D";
    else if (paths.renameFrom) status = "R";
    else if (paths.copyFrom) status = "C";
    else status = "M";
  }

  const previousPath =
    paths.renameFrom ??
    paths.copyFrom ??
    (paths.oldPath && paths.oldPath !== path ? paths.oldPath : undefined);

  return {
    path,
    previousPath,
    status: normalizeStatus(status),
    additions,
    deletions,
    binary,
    lines: diffLines,
  };
}


export function parseCommitDiff(diff: string): CommitFileDiff[] {
  if (!diff.trim()) return [];
  const source = diff.replace(/\r\n/g, "\n").split("\n");
  const sections: string[][] = [];
  let current: string[] | null = null;

  for (const line of source) {
    if (line.startsWith("diff --git ")) {
      if (current?.length) sections.push(current);
      current = [line];
      continue;
    }
    if (current) {
      current.push(line);
    } else if (line.trim()) {
      
      current = [line];
    }
  }
  if (current?.length) sections.push(current);

  return sections
    .map(parseSection)
    .filter((file): file is CommitFileDiff => file !== null);
}

function emptyFile(file: {
  status: string;
  path: string;
  previousPath?: string;
}): CommitFileDiff {
  return {
    path: file.path,
    previousPath: file.previousPath,
    status: normalizeStatus(file.status),
    additions: 0,
    deletions: 0,
    binary: false,
    lines: [],
  };
}






export function buildCommitFileDiffs(
  files: { status: string; path: string; previousPath?: string }[],
  diff: string,
): CommitFileDiff[] {
  const parsed = parseCommitDiff(diff);
  const remaining = new Map(parsed.map((file) => [file.path, file]));
  const result: CommitFileDiff[] = [];

  for (const file of files) {
    const hit =
      remaining.get(file.path) ??
      (file.previousPath ? remaining.get(file.previousPath) : undefined);
    if (!hit) {
      result.push(emptyFile(file));
      continue;
    }
    remaining.delete(hit.path);
    result.push({
      ...hit,
      path: file.path,
      previousPath: file.previousPath ?? hit.previousPath,
      status: normalizeStatus(file.status || hit.status),
    });
  }

  return [...result, ...remaining.values()];
}

export function summarizeCommitDiff(files: CommitFileDiff[]): CommitDiffSummary {
  return files.reduce<CommitDiffSummary>(
    (summary, file) => ({
      files: summary.files + 1,
      additions: summary.additions + file.additions,
      deletions: summary.deletions + file.deletions,
      binary: summary.binary + (file.binary ? 1 : 0),
    }),
    { files: 0, additions: 0, deletions: 0, binary: 0 },
  );
}
