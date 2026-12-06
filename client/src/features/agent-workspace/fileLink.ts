export interface FileLinkTarget {
  
  path: string;
  
  line: number | null;
  rootId?: string;
  rootName?: string;
}

export interface FileLinkRoot {
  rootId: string;
  name: string;
  workspacePath: string;
}







export interface ToolFileLinks {
  resolve: (raw: string) => FileLinkTarget | null;
  open: (target: FileLinkTarget) => void;
}


const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const DRIVE_PATH = /^[a-zA-Z]:\//;





const FILE_SEGMENT = /^[^/]*\.[^/]+/;
const TRAILING_LINE = /^(.*?):(\d+)(?::\d+)?$/;
const FRAGMENT_LINE = /^L?(\d+)/i;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function fragmentLine(fragment: string): number | null {
  const match = FRAGMENT_LINE.exec(fragment.replace(/^#/, ""));
  return match ? Number(match[1]) : null;
}

function normalizePath(value: string): string | null {
  const path = value.replace(/\\/g, "/");
  const prefix = DRIVE_PATH.test(path)
    ? path.slice(0, 3)
    : path.startsWith("/") ? "/" : "";
  const segments: string[] = [];
  for (const segment of path.slice(prefix.length).split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!segments.length || segments[segments.length - 1] === "..") {
        if (prefix) return null;
        segments.push(segment);
      } else segments.pop();
    } else segments.push(segment);
  }
  return prefix + segments.join("/");
}


function toWorkspaceRelative(
  value: string,
  workspacePath?: string | null,
): string | null {
  if (!value.startsWith("/") && !DRIVE_PATH.test(value)) return value;
  const root = workspacePath
    ? normalizePath(workspacePath)?.replace(/\/+$/, "")
    : "";
  if (!root || value === root) return null;
  return value.startsWith(`${root}/`) ? value.slice(root.length + 1) : null;
}

function parseCandidate(
  candidate: string,
  workspacePath?: string | null,
  roots: readonly FileLinkRoot[] = [],
): FileLinkTarget | null {
  if (!candidate) return null;

  let value = candidate.trim();
  if (/^file:/i.test(value)) {
    
    value = value.replace(/^file:\/\/+/i, "/").replace(/^file:/i, "");
  } else if (
    SCHEME.test(value) &&
    !/^[a-zA-Z]:[\\/]/.test(value) &&
    !TRAILING_LINE.test(value)
  ) {
    return null;
  }

  const hashIndex = value.indexOf("#");
  const fragment = hashIndex >= 0 ? value.slice(hashIndex + 1) : "";
  if (hashIndex >= 0) value = value.slice(0, hashIndex);
  const queryIndex = value.indexOf("?");
  if (queryIndex >= 0) value = value.slice(0, queryIndex);

  value = decode(value).replace(/\\/g, "/").trim();
  if (!value || value === ".") return null;
  if (value.startsWith("./")) value = value.slice(2);

  const match = TRAILING_LINE.exec(value);
  const pathPart = match?.[1] ? match[1] : value;
  const inlineLine = match?.[1] ? Number(match[2]) : null;

  
  if (SCHEME.test(pathPart) && !DRIVE_PATH.test(pathPart)) return null;

  
  const absolute = pathPart.startsWith("/") || DRIVE_PATH.test(pathPart);
  const hasParentSegments = pathPart.split("/").includes("..");
  if (!absolute && hasParentSegments && !workspacePath) return null;
  const resolved = normalizePath(
    !absolute && hasParentSegments ? `${workspacePath}/${pathPart}` : pathPart,
  );
  if (!resolved) return null;
  const root = [...roots]
    .sort((a, b) => b.workspacePath.length - a.workspacePath.length)
    .find((entry) => {
      const base = normalizePath(entry.workspacePath)?.replace(/\/+$/, "");
      return base && resolved.startsWith(`${base}/`);
    });
  const relative = toWorkspaceRelative(
    resolved,
    root?.workspacePath ?? workspacePath,
  );
  if (!relative) return null;

  const segments = relative.split("/");
  if (
    !segments.every((segment) => segment && segment !== "." && segment !== "..")
  )
    return null;
  if (!FILE_SEGMENT.test(segments[segments.length - 1])) return null;

  return {
    path: relative,
    line: inlineLine ?? (fragment ? fragmentLine(fragment) : null),
    ...(root ? { rootId: root.rootId, rootName: root.name } : {}),
  };
}









export function parseFileLink(
  href: string | undefined,
  label: string | undefined,
  workspacePath?: string | null,
  roots: readonly FileLinkRoot[] = [],
): FileLinkTarget | null {
  const raw = (href ?? "").trim();
  
  if (raw) return parseCandidate(raw, workspacePath, roots);
  return parseCandidate((label ?? "").trim(), workspacePath, roots);
}








export function resolveDocumentRelativePath(
  value: string,
  documentPath?: string | null,
): string | null {
  const parts = (documentPath ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .slice(0, -1)
    .filter(Boolean);
  for (const part of value.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join("/") : null;
}









export type DocumentLink =
  | { kind: "external" }
  | { kind: "file"; target: FileLinkTarget }
  | { kind: "unresolved" };


const EXTERNAL_SCHEME = /^(?:https?|mailto|tel|data|blob|javascript|ftp):/i;









export function resolveDocumentLink(
  href: string | undefined,
  documentPath?: string | null,
  rootId?: string,
): DocumentLink {
  const raw = (href ?? "").trim();
  
  if (!raw || raw.startsWith("#")) return { kind: "external" };
  if (raw.startsWith("//") || EXTERNAL_SCHEME.test(raw))
    return { kind: "external" };

  const match = TRAILING_LINE.exec(raw);
  let value = match?.[1] ? match[1] : raw;
  const inlineLine = match?.[1] ? Number(match[2]) : null;
  if (
    /^file:/i.test(value) ||
    value.startsWith("/") ||
    DRIVE_PATH.test(value)
  )
    return { kind: "unresolved" };
  if (SCHEME.test(value)) return { kind: "external" };

  const hashIndex = value.indexOf("#");
  const fragment = hashIndex >= 0 ? value.slice(hashIndex + 1) : "";
  if (hashIndex >= 0) value = value.slice(0, hashIndex);
  const queryIndex = value.indexOf("?");
  if (queryIndex >= 0) value = value.slice(0, queryIndex);

  const cleaned = decode(value).replace(/\\/g, "/").trim();
  if (!cleaned || cleaned === ".") return { kind: "unresolved" };
  const path = resolveDocumentRelativePath(cleaned, documentPath);
  if (
    !path ||
    !path
      .split("/")
      .every((segment) => segment && segment !== "." && segment !== "..")
  )
    return { kind: "unresolved" };

  return {
    kind: "file",
    target: {
      path,
      line: inlineLine ?? (fragment ? fragmentLine(fragment) : null),
      ...(rootId ? { rootId } : {}),
    },
  };
}
