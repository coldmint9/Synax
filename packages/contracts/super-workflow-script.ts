import {
  SUPER_MAX_REPEAT_ROUNDS,
  SUPER_TASK_TYPES,
  type SuperArtifactKind,
  type SuperArtifactSpec,
  type SuperMapSpec,
  type SuperNodeKind,
  type SuperRepeatSpec,
  type SuperStage,
  type SuperTaskType,
} from "./super-coding.js";

const MAX_SCRIPT_CHARS = 20_000;
const MAX_TOKENS = 8_000;
const MAX_DEPTH = 16;
const ARTIFACT_KINDS = new Set<SuperArtifactKind>([
  "summary",
  "diff",
  "file",
  "finding",
  "plan",
  "other",
]);
const TASK_TYPES = new Set<string>(SUPER_TASK_TYPES);
const NODE_CALLS = new Set(["task", "map", "join", "gate", "repeat"]);
const TOP_CALLS = new Set(["workflow", "stage", "phase", ...NODE_CALLS]);
const BANNED_IDENTS = new Set([
  "import",
  "export",
  "eval",
  "Function",
  "require",
  "new",
  "class",
  "if",
  "for",
  "while",
  "switch",
  "return",
  "function",
  "const",
  "let",
  "var",
  "await",
  "async",
  "this",
  "window",
  "global",
  "process",
  "Date",
]);

export type CompiledSuperWorkflowNode = {
  id: string;
  title: string;
  taskType: SuperTaskType;
  objective: string;
  deliverable: string;
  acceptance?: string[];
  scope?: string[];
  requires?: string[];
  stageId?: string;
  produces?: SuperArtifactSpec[];
  requiresArtifacts?: string[];
  kind?: SuperNodeKind;
  map?: SuperMapSpec;
  repeat?: SuperRepeatSpec;
};

export type CompileSuperWorkflowResult =
  | {
      ok: true;
      title?: string;
      stages?: Array<Pick<SuperStage, "id" | "title" | "nodeIds">>;
      nodes: CompiledSuperWorkflowNode[];
    }
  | { ok: false; code: "SCRIPT_INVALID" | "SCRIPT_UNSUPPORTED"; message: string };

type Token =
  | { kind: "id"; value: string; line: number; column: number }
  | { kind: "string"; value: string; line: number; column: number }
  | { kind: "number"; value: number; line: number; column: number }
  | { kind: "bool"; value: boolean; line: number; column: number }
  | { kind: "null"; line: number; column: number }
  | { kind: "punct"; value: string; line: number; column: number };

class ScriptError extends Error {
  constructor(
    readonly code: "SCRIPT_INVALID" | "SCRIPT_UNSUPPORTED",
    message: string,
  ) {
    super(message);
  }
}

function at(line: number, column: number, message: string): string {
  return `${message} (line ${line}, column ${column})`;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let column = 1;
  const startLine = () => line;
  const startCol = () => column;

  const bump = (): string => {
    const ch = source[i] ?? "";
    i += 1;
    if (ch === "\n") {
      line += 1;
      column = 1;
    } else column += 1;
    return ch;
  };

  while (i < source.length) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      bump();
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") bump();
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const l = startLine();
      const c = startCol();
      bump();
      bump();
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/"))
        bump();
      if (i >= source.length)
        throw new ScriptError("SCRIPT_INVALID", at(l, c, "Unclosed comment."));
      bump();
      bump();
      continue;
    }
    if (ch === "`") {
      throw new ScriptError(
        "SCRIPT_UNSUPPORTED",
        at(line, column, "Template literals are not allowed; use a plain string."),
      );
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const l = startLine();
      const c = startCol();
      bump();
      let value = "";
      while (i < source.length && source[i] !== quote) {
        const next = bump();
        if (next === "\n")
          throw new ScriptError("SCRIPT_INVALID", at(l, c, "Unclosed string."));
        if (next === "\\") {
          const escaped = bump();
          if (escaped === "n") value += "\n";
          else if (escaped === "t") value += "\t";
          else if (escaped === "r") value += "\r";
          else value += escaped;
        } else value += next;
      }
      if (i >= source.length || source[i] !== quote)
        throw new ScriptError("SCRIPT_INVALID", at(l, c, "Unclosed string."));
      bump();
      tokens.push({ kind: "string", value, line: l, column: c });
    } else if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const l = startLine();
      const c = startCol();
      let raw = "";
      if (ch === "-") raw += bump();
      if (i >= source.length || source[i]! < "0" || source[i]! > "9")
        throw new ScriptError(
          "SCRIPT_UNSUPPORTED",
          at(l, c, "Bare operators are not allowed."),
        );
      while (i < source.length && source[i]! >= "0" && source[i]! <= "9")
        raw += bump();
      if (source[i] === ".") {
        raw += bump();
        while (i < source.length && source[i]! >= "0" && source[i]! <= "9")
          raw += bump();
      }
      tokens.push({ kind: "number", value: Number(raw), line: l, column: c });
    } else if (/[A-Za-z_]/.test(ch)) {
      const l = startLine();
      const c = startCol();
      let value = "";
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i]!)) value += bump();
      if (value === "true" || value === "false")
        tokens.push({ kind: "bool", value: value === "true", line: l, column: c });
      else if (value === "null") tokens.push({ kind: "null", line: l, column: c });
      else tokens.push({ kind: "id", value, line: l, column: c });
    } else if ("(){}[],:;".includes(ch)) {
      tokens.push({
        kind: "punct",
        value: bump(),
        line: startLine(),
        column: startCol() - 1,
      });
    } else if ("=+*!<>&|.?".includes(ch)) {
      throw new ScriptError(
        "SCRIPT_UNSUPPORTED",
        at(line, column, `Expressions and operators are not allowed (${ch}).`),
      );
    } else {
      throw new ScriptError(
        "SCRIPT_INVALID",
        at(line, column, `Unexpected character ${JSON.stringify(ch)}.`),
      );
    }
    if (tokens.length > MAX_TOKENS)
      throw new ScriptError("SCRIPT_INVALID", "Script has too many tokens.");
  }
  return tokens;
}

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

function parseValue(
  tokens: Token[],
  index: { i: number },
  depth: number,
): JsonValue {
  if (depth > MAX_DEPTH)
    throw new ScriptError("SCRIPT_INVALID", "Script nesting is too deep.");
  const token = tokens[index.i];
  if (!token) throw new ScriptError("SCRIPT_INVALID", "Unexpected end of script.");
  if (token.kind === "string") {
    index.i += 1;
    return token.value;
  }
  if (token.kind === "number") {
    index.i += 1;
    return token.value;
  }
  if (token.kind === "bool") {
    index.i += 1;
    return token.value;
  }
  if (token.kind === "null") {
    index.i += 1;
    return null;
  }
  if (token.kind === "punct" && token.value === "[") {
    index.i += 1;
    const list: JsonValue[] = [];
    if (tokens[index.i]?.kind === "punct" && (tokens[index.i] as Token & { value?: string }).value === "]") {
      index.i += 1;
      return list;
    }
    while (true) {
      list.push(parseValue(tokens, index, depth + 1));
      const next = tokens[index.i];
      if (next?.kind === "punct" && next.value === ",") {
        index.i += 1;
        if (tokens[index.i]?.kind === "punct" && (tokens[index.i] as { value?: string }).value === "]") {
          index.i += 1;
          return list;
        }
        continue;
      }
      if (next?.kind === "punct" && next.value === "]") {
        index.i += 1;
        return list;
      }
      throw new ScriptError(
        "SCRIPT_INVALID",
        at(next?.line ?? token.line, next?.column ?? token.column, "Expected ',' or ']' in array."),
      );
    }
  }
  if (token.kind === "punct" && token.value === "{") {
    index.i += 1;
    const object: { [key: string]: JsonValue } = {};
    if (tokens[index.i]?.kind === "punct" && (tokens[index.i] as { value?: string }).value === "}") {
      index.i += 1;
      return object;
    }
    while (true) {
      const keyTok = tokens[index.i];
      let key: string;
      if (keyTok?.kind === "string") key = keyTok.value;
      else if (keyTok?.kind === "id") key = keyTok.value;
      else
        throw new ScriptError(
          "SCRIPT_INVALID",
          at(keyTok?.line ?? token.line, keyTok?.column ?? token.column, "Expected an object key."),
        );
      index.i += 1;
      const colon = tokens[index.i];
      if (colon?.kind !== "punct" || colon.value !== ":")
        throw new ScriptError(
          "SCRIPT_INVALID",
          at(colon?.line ?? keyTok.line, colon?.column ?? keyTok.column, "Expected ':' after object key."),
        );
      index.i += 1;
      object[key] = parseValue(tokens, index, depth + 1);
      const next = tokens[index.i];
      if (next?.kind === "punct" && next.value === ",") {
        index.i += 1;
        if (tokens[index.i]?.kind === "punct" && (tokens[index.i] as { value?: string }).value === "}") {
          index.i += 1;
          return object;
        }
        continue;
      }
      if (next?.kind === "punct" && next.value === "}") {
        index.i += 1;
        return object;
      }
      throw new ScriptError(
        "SCRIPT_INVALID",
        at(next?.line ?? token.line, next?.column ?? token.column, "Expected ',' or '}' in object."),
      );
    }
  }
  if (token.kind === "id") {
    if (BANNED_IDENTS.has(token.value))
      throw new ScriptError(
        "SCRIPT_UNSUPPORTED",
        at(token.line, token.column, `${token.value} is not allowed in a workflow script.`),
      );
    throw new ScriptError(
      "SCRIPT_UNSUPPORTED",
      at(token.line, token.column, "Variables and identifiers cannot be used as values."),
    );
  }
  throw new ScriptError(
    "SCRIPT_INVALID",
    at(token.line, token.column, "Expected a string, number, array or object."),
  );
}

function asString(value: JsonValue, label: string, line: number, column: number): string {
  if (typeof value !== "string" || !value.trim())
    throw new ScriptError("SCRIPT_INVALID", at(line, column, `${label} must be a nonempty string.`));
  return value.trim();
}

function asStringList(value: JsonValue, label: string, line: number, column: number): string[] {
  if (typeof value === "string") return [asString(value, label, line, column)];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim()))
    throw new ScriptError(
      "SCRIPT_INVALID",
      at(line, column, `${label} must be a string or an array of strings.`),
    );
  return value.map((item) => (item as string).trim());
}

function asObject(
  value: JsonValue,
  label: string,
  line: number,
  column: number,
): { [key: string]: JsonValue } {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new ScriptError("SCRIPT_INVALID", at(line, column, `${label} must be an object.`));
  return value;
}

function asTaskType(value: JsonValue, line: number, column: number): SuperTaskType {
  if (typeof value !== "string" || !TASK_TYPES.has(value))
    throw new ScriptError(
      "SCRIPT_INVALID",
      at(line, column, `type must be one of ${SUPER_TASK_TYPES.join(", ")}.`),
    );
  return value as SuperTaskType;
}

function asProduces(value: JsonValue, line: number, column: number): SuperArtifactSpec[] {
  if (!Array.isArray(value))
    throw new ScriptError("SCRIPT_INVALID", at(line, column, "produces must be an array."));
  return value.map((item, index) => {
    const object = asObject(item, `produces[${index}]`, line, column);
    const kind = object.kind;
    if (typeof kind !== "string" || !ARTIFACT_KINDS.has(kind as SuperArtifactKind))
      throw new ScriptError("SCRIPT_INVALID", at(line, column, `produces[${index}].kind is invalid.`));
    const spec: SuperArtifactSpec = {
      id: asString(object.id, `produces[${index}].id`, line, column),
      kind: kind as SuperArtifactKind,
      title: asString(object.title, `produces[${index}].title`, line, column),
    };
    if (object.ref !== undefined)
      spec.ref = asString(object.ref, `produces[${index}].ref`, line, column);
    return spec;
  });
}

function defaultBrief(title: string, kind: SuperNodeKind): { objective: string; deliverable: string } {
  if (kind === "join")
    return { objective: `Join ${title}`, deliverable: `Combined result of ${title}` };
  if (kind === "gate")
    return { objective: `Gate ${title}`, deliverable: `Gate decision for ${title}` };
  return { objective: title, deliverable: title };
}

function compileNode(
  kind: SuperNodeKind,
  id: string,
  fields: { [key: string]: JsonValue },
  line: number,
  column: number,
): CompiledSuperWorkflowNode {
  const title =
    fields.title !== undefined ? asString(fields.title, "title", line, column) : id;
  const typeValue = fields.type ?? fields.taskType;
  const taskType = typeValue !== undefined ? asTaskType(typeValue, line, column) : "implement";
  const brief = defaultBrief(title, kind);
  const node: CompiledSuperWorkflowNode = {
    id,
    title,
    taskType,
    objective:
      fields.objective !== undefined
        ? asString(fields.objective, "objective", line, column)
        : brief.objective,
    deliverable:
      fields.deliverable !== undefined
        ? asString(fields.deliverable, "deliverable", line, column)
        : brief.deliverable,
    kind,
  };
  if (fields.acceptance !== undefined)
    node.acceptance = asStringList(fields.acceptance, "acceptance", line, column);
  if (fields.scope !== undefined)
    node.scope = asStringList(fields.scope, "scope", line, column);
  if (fields.requires !== undefined)
    node.requires = asStringList(fields.requires, "requires", line, column);
  const stage = fields.stage ?? fields.stageId;
  if (stage !== undefined) node.stageId = asString(stage, "stage", line, column);
  if (fields.produces !== undefined) node.produces = asProduces(fields.produces, line, column);
  if (fields.requiresArtifacts !== undefined)
    node.requiresArtifacts = asStringList(
      fields.requiresArtifacts,
      "requiresArtifacts",
      line,
      column,
    );
  if (kind === "map") {
    if (fields.items === undefined)
      throw new ScriptError("SCRIPT_INVALID", at(line, column, "map() requires items."));
    const items = asStringList(fields.items, "items", line, column);
    if (!items.length)
      throw new ScriptError("SCRIPT_INVALID", at(line, column, "map() requires items."));
    const map: SuperMapSpec = { items };
    if (fields.title !== undefined) map.title = title;
    if (fields.objective !== undefined) map.objective = node.objective;
    if (fields.deliverable !== undefined) map.deliverable = node.deliverable;
    if (fields.scope !== undefined) map.scope = node.scope;
    if (typeValue !== undefined) map.taskType = taskType;
    node.map = map;
  }
  if (kind === "repeat") {
    const maxRounds = fields.maxRounds;
    if (typeof maxRounds !== "number" || !Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > SUPER_MAX_REPEAT_ROUNDS)
      throw new ScriptError(
        "SCRIPT_INVALID",
        at(line, column, `repeat() requires maxRounds as an integer from 1 to ${SUPER_MAX_REPEAT_ROUNDS}.`),
      );
    const repeat: SuperRepeatSpec = { maxRounds };
    if (fields.untilArtifact !== undefined)
      repeat.untilArtifact = asString(fields.untilArtifact, "untilArtifact", line, column);
    node.repeat = repeat;
  }
  const known = new Set([
    "title",
    "type",
    "taskType",
    "objective",
    "deliverable",
    "acceptance",
    "scope",
    "requires",
    "stage",
    "stageId",
    "produces",
    "requiresArtifacts",
    "items",
    "maxRounds",
    "untilArtifact",
  ]);
  for (const key of Object.keys(fields)) {
    if (!known.has(key))
      throw new ScriptError("SCRIPT_INVALID", at(line, column, `Unknown field ${key}.`));
  }
  if (kind !== "map" && fields.items !== undefined)
    throw new ScriptError("SCRIPT_INVALID", at(line, column, "items is only valid on map()."));
  if (kind !== "repeat" && (fields.maxRounds !== undefined || fields.untilArtifact !== undefined))
    throw new ScriptError("SCRIPT_INVALID", at(line, column, "maxRounds and untilArtifact are only valid on repeat()."));
  return node;
}

export function compileSuperWorkflowScript(script: string): CompileSuperWorkflowResult {
  try {
    if (typeof script !== "string" || !script.trim())
      return { ok: false, code: "SCRIPT_INVALID", message: "Script is empty." };
    if (script.length > MAX_SCRIPT_CHARS)
      return {
        ok: false,
        code: "SCRIPT_INVALID",
        message: `Script exceeds ${MAX_SCRIPT_CHARS} characters.`,
      };
    const tokens = tokenize(script);
    const index = { i: 0 };
    let title: string | undefined;
    const stages: Array<Pick<SuperStage, "id" | "title" | "nodeIds">> = [];
    const nodes: CompiledSuperWorkflowNode[] = [];
    const seen = new Set<string>();

    while (index.i < tokens.length) {
      const token = tokens[index.i]!;
      if (token.kind !== "id")
        throw new ScriptError(
          "SCRIPT_INVALID",
          at(token.line, token.column, "Expected a top-level call such as task() or map()."),
        );
      if (BANNED_IDENTS.has(token.value) || !TOP_CALLS.has(token.value))
        throw new ScriptError(
          token.value === "import" || BANNED_IDENTS.has(token.value)
            ? "SCRIPT_UNSUPPORTED"
            : "SCRIPT_INVALID",
          at(
            token.line,
            token.column,
            BANNED_IDENTS.has(token.value)
              ? `${token.value} is not allowed; the script is compiled into a DAG, not executed.`
              : `Unknown call ${token.value}(). Use workflow, stage, task, map, join, gate or repeat.`,
          ),
        );
      index.i += 1;
      const open = tokens[index.i];
      if (open?.kind !== "punct" || open.value !== "(")
        throw new ScriptError(
          "SCRIPT_INVALID",
          at(open?.line ?? token.line, open?.column ?? token.column, `Expected '(' after ${token.value}.`),
        );
      index.i += 1;
      const args: JsonValue[] = [];
      if (!(tokens[index.i]?.kind === "punct" && (tokens[index.i] as { value?: string }).value === ")")) {
        while (true) {
          args.push(parseValue(tokens, index, 1));
          const next = tokens[index.i];
          if (next?.kind === "punct" && next.value === ",") {
            index.i += 1;
            if (tokens[index.i]?.kind === "punct" && (tokens[index.i] as { value?: string }).value === ")")
              break;
            continue;
          }
          break;
        }
      }
      const close = tokens[index.i];
      if (close?.kind !== "punct" || close.value !== ")")
        throw new ScriptError(
          "SCRIPT_INVALID",
          at(close?.line ?? token.line, close?.column ?? token.column, `Expected ')' to close ${token.value}().`),
        );
      index.i += 1;
      if (tokens[index.i]?.kind === "punct" && (tokens[index.i] as { value?: string }).value === ";")
        index.i += 1;

      if (token.value === "workflow") {
        if (args.length === 1 && typeof args[0] === "string")
          title = asString(args[0], "workflow title", token.line, token.column);
        else if (args.length === 1 && args[0] && typeof args[0] === "object" && !Array.isArray(args[0]))
          title = asString(args[0].title, "workflow title", token.line, token.column);
        else
          throw new ScriptError(
            "SCRIPT_INVALID",
            at(token.line, token.column, 'workflow() takes a title string or { title }.'),
          );
        continue;
      }
      if (token.value === "stage" || token.value === "phase") {
        if (args.length < 1 || typeof args[0] !== "string")
          throw new ScriptError(
            "SCRIPT_INVALID",
            at(token.line, token.column, "stage() takes an id and optional { title, nodeIds }."),
          );
        const id = asString(args[0], "stage id", token.line, token.column);
        const fields =
          args[1] !== undefined ? asObject(args[1], "stage fields", token.line, token.column) : {};
        stages.push({
          id,
          title:
            fields.title !== undefined
              ? asString(fields.title, "stage title", token.line, token.column)
              : id,
          nodeIds:
            fields.nodeIds !== undefined
              ? asStringList(fields.nodeIds, "nodeIds", token.line, token.column)
              : [],
        });
        continue;
      }
      if (!NODE_CALLS.has(token.value))
        throw new ScriptError(
          "SCRIPT_INVALID",
          at(token.line, token.column, `Unknown call ${token.value}().`),
        );
      if (args.length < 1 || typeof args[0] !== "string")
        throw new ScriptError(
          "SCRIPT_INVALID",
          at(token.line, token.column, `${token.value}() takes an id and an optional fields object.`),
        );
      const id = asString(args[0], "node id", token.line, token.column);
      if (seen.has(id))
        throw new ScriptError("SCRIPT_INVALID", at(token.line, token.column, `Duplicate node id ${id}.`));
      seen.add(id);
      const fields =
        args[1] !== undefined ? asObject(args[1], `${token.value} fields`, token.line, token.column) : {};
      if (args.length > 2)
        throw new ScriptError(
          "SCRIPT_INVALID",
          at(token.line, token.column, `${token.value}() takes at most two arguments.`),
        );
      nodes.push(
        compileNode(token.value as SuperNodeKind, id, fields, token.line, token.column),
      );
    }

    if (!nodes.length)
      return {
        ok: false,
        code: "SCRIPT_INVALID",
        message: "Script must declare at least one task, map, join, gate or repeat node.",
      };
    return {
      ok: true,
      ...(title ? { title } : {}),
      ...(stages.length ? { stages } : {}),
      nodes,
    };
  } catch (error) {
    if (error instanceof ScriptError)
      return { ok: false, code: error.code, message: error.message };
    return {
      ok: false,
      code: "SCRIPT_INVALID",
      message: error instanceof Error ? error.message : "Failed to compile workflow script.",
    };
  }
}
