import { ZodError } from "zod/v4";
const EDIT_EXAMPLE =
  '{"file_path":"src/file.ts","old_string":"exact current text","new_string":"replacement"}';
const MULTI_EDIT_EXAMPLE =
  '{"file_path":"src/file.ts","edits":[{"old_string":"exact current text","new_string":"replacement"}]}';

const MAX_ISSUES = 5;
const MAX_DIAGNOSTIC_LENGTH = 1_400;
const MAX_TOOL_ID_LENGTH = 96;
const MAX_PATH_SEGMENT_LENGTH = 64;

type ValidationIssue = {
  code: string;
  path: readonly unknown[];
  message: string;
  input?: unknown;
  expected?: unknown;
  origin?: unknown;
  maximum?: unknown;
  minimum?: unknown;
  format?: unknown;
  divisor?: unknown;
  inclusive?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isValidationIssue(value: unknown): value is ValidationIssue {
  if (!isRecord(value)) return false;
  return (
    typeof value.code === "string" &&
    Array.isArray(value.path) &&
    typeof value.message === "string"
  );
}

function readIssues(error: unknown): ValidationIssue[] | undefined {
  try {
    if (error instanceof ZodError) {
      return Array.isArray(error.issues) && error.issues.every(isValidationIssue)
        ? error.issues
        : undefined;
    }
    if (!isRecord(error) || error.name !== "ZodError") return undefined;
    return Array.isArray(error.issues) && error.issues.every(isValidationIssue)
      ? error.issues.map((issue) => issue as unknown as ValidationIssue)
      : undefined;
  } catch {
    return undefined;
  }
}

function safeLabel(value: string, limit: number): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, limit);
}

function formatPath(path: readonly unknown[]): string {
  if (path.length === 0) return "(root)";
  let result = "";
  for (const segment of path) {
    if (typeof segment === "number" && Number.isInteger(segment) && segment >= 0) {
      result += `[${segment}]`;
    } else if (typeof segment === "string") {
      const label = safeLabel(segment, MAX_PATH_SEGMENT_LENGTH);
      result += /^[A-Za-z_$][\w$]*$/.test(label)
        ? `${result ? "." : ""}${label}`
        : `[${label || "?"}]`;
    } else {
      result += "[?]";
    }
  }
  return result || "(root)";
}

function readPath(value: unknown, path: readonly unknown[]): unknown {
  let current = value;
  for (const segment of path) {
    if (!isRecord(current) && !Array.isArray(current)) return undefined;
    if (typeof segment !== "string" && typeof segment !== "number") return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(current, String(segment));
    if (!descriptor || !("value" in descriptor)) return undefined;
    current = descriptor.value;
  }
  return current;
}

function numeric(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "bigint") return value.toString();
  return undefined;
}

function typeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (value instanceof Date) return "date";
  if (typeof value === "number" && Number.isNaN(value)) return "nan";
  return typeof value;
}

function isWriteContentIssue(toolId: string, issue: ValidationIssue): boolean {
  const last = issue.path.at(-1);
  const field = typeof last === "string" ? last.toLowerCase() : "";
  const writeTool = /(?:^|[.:-])(write|patch|generate)(?:$|[.:-])/.test(toolId);
  return writeTool && ["content", "contents", "body", "text"].includes(field);
}

function numberFromIssueOrArgs(issue: ValidationIssue, args: unknown): string | undefined {
  return numeric(issue.input) ?? numeric(readPath(args, issue.path));
}








const NAMED_CUSTOM_ADVICE: Record<string, Record<string, string>> = {
  "file.read": {
    byteOffset: "send either a line page { startLine, lineCount } or a byte page { byteOffset, expectedRevision }, not both; finish a partial last line (lineComplete false) with the byteOffset that page reports",
    expectedRevision: "for a non-zero byteOffset, supply the previous page's revision as expectedRevision; otherwise restart at byteOffset 0",
  },
};

function namedCustomAdvice(toolId: string, issue: ValidationIssue): string | undefined {
  const field = issue.path.length === 1 ? issue.path[0] : undefined;
  return typeof field === "string" ? NAMED_CUSTOM_ADVICE[toolId]?.[field] : undefined;
}


function sentKeys(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value)
    .slice(0, 6)
    .map((key) => safeLabel(key, 24))
    .filter(Boolean);
  return keys.length > 0 ? keys.join(", ") : undefined;
}







function editArgumentAdvice(
  toolId: string,
  issue: ValidationIssue,
  args: unknown,
): string | undefined {
  const example = toolId === "file.multi_edit" ? MULTI_EDIT_EXAMPLE : EDIT_EXAMPLE;
  const [root, index, field] = issue.path;
  const target = typeof readPath(args, ["file_path"]) === "string"
    ? ""
    : " The field is file_path, not path.";
  if (root === "file_path")
    return `file_path is required: name the existing file this call edits.${target} ${example}`;
  if (toolId === "file.edit") {
    if (root === "old_string")
      return `old_string is required: read the file and copy the exact current text, including indentation. ${example}`;
    if (root === "new_string")
      return `new_string is required; send an empty string to delete old_string. ${example}`;
    if (root === "replace_all")
      return "replace_all is a boolean: true replaces every occurrence, omitted replaces the unique match";
    return undefined;
  }
  if (root === "edits") {
    if (typeof index !== "number")
      return `edits is a non-empty array of { old_string, new_string, replace_all? }: ${example}`;
    const entry = readPath(args, ["edits", index]);
    const keys = sentKeys(entry);
    if (field === undefined)
      return `each edits entry needs old_string and new_string${keys ? ` (this entry has ${keys})` : ""}: ${example}`;
    if (field === "old_string")
      return `edits[${index}].old_string is required: copy the exact current text. ${example}`;
    if (field === "new_string")
      return `edits[${index}].new_string is required; send an empty string to delete old_string. ${example}`;
    if (field === "replace_all")
      return "replace_all is a boolean: true replaces every occurrence, omitted replaces the unique match";
    return example;
  }
  return undefined;
}

function formatIssue(toolId: string, args: unknown, issue: ValidationIssue): string {
  const code = safeLabel(issue.code, 40);
  const path = formatPath(issue.path);
  const details: string[] = [];
  let advice: string;

  switch (issue.code) {
    case "invalid_type": {
      const expected = typeof issue.expected === "string"
        ? safeLabel(issue.expected, 40)
        : "the required type";
      const received = typeName(issue.input === undefined ? readPath(args, issue.path) : issue.input);
      details.push(`expected ${expected}`);
      if (received) details.push(`received ${received}`);
      advice = `provide ${expected} for this field`;
      break;
    }
    case "too_big": {
      const maximum = numeric(issue.maximum);
      if (maximum !== undefined) details.push(`maximum ${maximum}${issue.inclusive === false ? ' (exclusive)' : ''}`);
      const received = issue.origin === "number" || issue.origin === "int"
        ? numberFromIssueOrArgs(issue, args)
        : undefined;
      if (received !== undefined) details.push(`received ${received}`);
      if (isWriteContentIssue(toolId, issue)) {
        advice = "shrink the write scope or split it into semantic operations; do not silently truncate or retry automatically";
      } else if (issue.origin === "array" || issue.origin === "set") {
        advice = "reduce the number of items in this operation";
      } else if (issue.origin === "number" || issue.origin === "int") {
        advice = "use a smaller number within the allowed limit";
      } else {
        advice = "shorten this field without echoing its value";
      }
      break;
    }
    case "too_small": {
      const minimum = numeric(issue.minimum);
      if (minimum !== undefined) details.push(`minimum ${minimum}${issue.inclusive === false ? ' (exclusive)' : ''}`);
      const received = issue.origin === "number" || issue.origin === "int"
        ? numberFromIssueOrArgs(issue, args)
        : undefined;
      if (received !== undefined) details.push(`received ${received}`);
      advice = issue.origin === "array" || issue.origin === "set"
        ? "provide more items when the operation semantically requires them"
        : issue.origin === "number" || issue.origin === "int"
          ? "use a number meeting the minimum"
          : "provide a non-empty value of the required size";
      break;
    }
    case "invalid_format": {
      const format = typeof issue.format === "string"
        ? safeLabel(issue.format, 40)
        : "the required format";
      details.push(`format ${format}`);
      advice = `use a value matching the ${format} format`;
      break;
    }
    case "not_multiple_of": {
      const divisor = numeric(issue.divisor);
      if (divisor !== undefined) details.push(`multiple of ${divisor}`);
      advice = "use a value satisfying the required numeric step";
      break;
    }
    case "unrecognized_keys":
      advice = "remove fields not present in the tool argument schema";
      break;
    case "invalid_value":
      advice = "choose one of the values allowed by the tool schema";
      break;
    case "invalid_union":
      advice = "provide arguments matching one supported input shape";
      break;
    case "custom":
      advice = namedCustomAdvice(toolId, issue) ?? "adjust this field to satisfy the tool argument schema";
      break;
    default:
      advice = "adjust this field to satisfy the tool argument schema";
      break;
  }

  
  if (toolId === "file.edit" || toolId === "file.multi_edit")
    advice = editArgumentAdvice(toolId, issue, args) ?? advice;

  return `- [${code}] ${path}: ${details.length ? `${details.join(", ")}; ` : ""}${advice}.`;
}

function bound(text: string): string {
  if (text.length <= MAX_DIAGNOSTIC_LENGTH) return text;
  return `${text.slice(0, MAX_DIAGNOSTIC_LENGTH - 34).trimEnd()} … (diagnosis bounded)`;
}


export function formatToolInputError(
  toolId: string,
  args: unknown,
  error: unknown,
): string | undefined {
  const issues = readIssues(error);
  if (!issues || issues.length === 0) return undefined;

  const shown = issues.slice(0, MAX_ISSUES);
  const name = safeLabel(toolId, MAX_TOOL_ID_LENGTH) || "(unknown tool)";
  const lines = shown.map((issue) => formatIssue(name, args, issue));
  if (issues.length > shown.length) {
    lines.push(`- … ${issues.length - shown.length} additional validation issue(s) omitted.`);
  }
  return bound(`Tool input rejected for ${name} (${issues.length} issue(s)).\n${lines.join("\n")}`);
}
