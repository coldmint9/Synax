import { resolveToolName } from "../tool-name-resolution.js";

















const LITERAL_CALL =
  /\btools\s*\??\.\s*call\s*\(\s*(?:(["'])((?:\\.|(?!\1)[^\\\n])*)\1|`([^`$\\]*)`)/g;
const MAX_ID_LENGTH = 256;

export interface BlockedComposeCall {
  
  toolId: string;
  



  reason: "not-composable" | "unknown";
  
  suggestions: string[];
}






export function literalComposedToolIds(code: string): string[] {
  const ids: string[] = [];
  for (const match of stripComments(code).matchAll(LITERAL_CALL)) {
    const id = (match[2] ?? match[3] ?? "").replace(/\\(.)/g, "$1").trim();
    if (!id || id.length > MAX_ID_LENGTH || ids.includes(id)) continue;
    ids.push(id);
  }
  return ids;
}






export function admitComposedCalls(
  code: string,
  visibleToolIds: Iterable<string>,
  isComposable: (toolId: string) => boolean,
): BlockedComposeCall[] {
  const available = [...new Set(visibleToolIds)];
  const blocked: BlockedComposeCall[] = [];
  for (const literal of literalComposedToolIds(code)) {
    const resolution = resolveToolName(literal, available);
    if (!resolution.match) {
      blocked.push({
        toolId: literal,
        reason: "unknown",
        suggestions: resolution.suggestions,
      });
      continue;
    }
    if (!isComposable(resolution.match.toolId)) {
      blocked.push({
        toolId: resolution.match.toolId,
        reason: "not-composable",
        suggestions: [],
      });
    }
  }
  return blocked;
}










function stripComments(code: string): string {
  let out = "";
  let index = 0;
  while (index < code.length) {
    const char = code[index];
    const next = code[index + 1];
    if (char === "/" && next === "/") {
      while (index < code.length && code[index] !== "\n") {
        out += " ";
        index++;
      }
      continue;
    }
    if (char === "/" && next === "*") {
      out += "  ";
      index += 2;
      while (index < code.length && !(code[index] === "*" && code[index + 1] === "/")) {
        out += code[index] === "\n" ? "\n" : " ";
        index++;
      }
      if (index < code.length) {
        out += "  ";
        index += 2;
      }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      out += char;
      index++;
      while (index < code.length) {
        const inner = code[index];
        out += inner;
        if (inner === "\\" && index + 1 < code.length) {
          out += code[index + 1];
          index += 2;
          continue;
        }
        index++;
        if (inner === char) break;
      }
      continue;
    }
    out += char;
    index++;
  }
  return out;
}
