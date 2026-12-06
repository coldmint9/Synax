











export const DYNAMIC = "\u0001";

export interface ShellWord {
  
  text: string;
  
  glob: boolean;
  
  quoted: boolean;
}

export interface ShellRedirect {
  operator: string;
  
  fd: string | null;
  
  target: ShellWord | null;
}

export interface ShellCommand {
  words: ShellWord[];
  redirects: ShellRedirect[];
}

export type ShellSyntaxFeature =
  
  | "background"
  
  | "control_flow"
  
  | "process_substitution"
  
  | "dynamic_heredoc"
  
  | "unterminated"
  
  | "too_deep";

export interface ParsedShell {
  
  commands: ShellCommand[];
  features: Set<ShellSyntaxFeature>;
}

const MAX_DEPTH = 6;
const CONTROL_WORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done",
  "case", "esac", "select", "function", "in",
]);

const GROUPING_WORDS = new Set(["{", "}", "!"]);
const OPERATOR_CHARS = new Set(["|", "&", ";", "<", ">", "(", ")"]);

export function parseShell(source: string, home?: string): ParsedShell {
  const parsed: ParsedShell = { commands: [], features: new Set() };
  parseInto(source, parsed, 0, home);
  return parsed;
}


function matchParen(src: string, start: number): number {
  let depth = 1;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") { i++; continue; }
    if (ch === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) return -1;
      i = end;
      continue;
    }
    if (ch === '"') {
      for (i++; i < src.length && src[i] !== '"'; i++) if (src[i] === "\\") i++;
      if (i >= src.length) return -1;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return i + 1;
  }
  return -1;
}

function matchBacktick(src: string, start: number): number {
  for (let i = start; i < src.length; i++) {
    if (src[i] === "\\") { i++; continue; }
    if (src[i] === "`") return i + 1;
  }
  return -1;
}

function parseInto(src: string, out: ParsedShell, depth: number, home?: string): void {
  if (depth > MAX_DEPTH) {
    out.features.add("too_deep");
    return;
  }
  let current: ShellCommand = { words: [], redirects: [] };
  let pendingRedirect: ShellRedirect | null = null;
  let heredocNext: boolean = false;
  const heredocs: { delimiter: string; quoted: boolean; strip: boolean }[] = [];
  let text = "";
  let glob = false;
  let quoted = false;
  let inWord = false;

  const nested = (inner: string) => parseInto(inner, out, depth + 1, home);
  const flush = () => {
    if (pendingRedirect) {
      out.features.add("unterminated");
      pendingRedirect = null;
    }
    if (current.words.length || current.redirects.length) out.commands.push(current);
    current = { words: [], redirects: [] };
  };
  const endWord = () => {
    if (!inWord) return;
    const word: ShellWord = { text, glob, quoted };
    text = "";
    glob = false;
    quoted = false;
    inWord = false;
    if (heredocNext) {
      heredocNext = false;
      const redirect = pendingRedirect!;
      pendingRedirect = null;
      current.redirects.push(redirect);
      heredocs.push({ delimiter: word.text, quoted: word.quoted, strip: redirect.operator === "<<-" });
      return;
    }
    if (pendingRedirect) {
      pendingRedirect.target = word;
      current.redirects.push(pendingRedirect);
      pendingRedirect = null;
      return;
    }
    if (current.words.length === 0 && !word.quoted) {
      if (GROUPING_WORDS.has(word.text)) return;
      if (CONTROL_WORDS.has(word.text)) {
        out.features.add("control_flow");
        return;
      }
    }
    current.words.push(word);
  };
  
  const expansion = (i: number): number => {
    const next = src[i + 1];
    if (next === "(") {
      const end = matchParen(src, i + 2);
      if (end < 0) {
        out.features.add("unterminated");
        return src.length;
      }
      if (src[i + 2] !== "(") nested(src.slice(i + 2, end - 1));
      text += DYNAMIC;
      return end;
    }
    if (next === "{") {
      const end = src.indexOf("}", i + 2);
      if (end < 0) {
        out.features.add("unterminated");
        return src.length;
      }
      text += DYNAMIC;
      return end + 1;
    }
    if (next !== undefined && /[A-Za-z_]/.test(next)) {
      let j = i + 1;
      while (j < src.length && /\w/.test(src[j])) j++;
      text += DYNAMIC;
      return j;
    }
    if (next !== undefined && /[0-9@*#?$!-]/.test(next)) {
      text += DYNAMIC;
      return i + 2;
    }
    text += "$";
    return i + 1;
  };
  const backtick = (i: number): number => {
    const end = matchBacktick(src, i + 1);
    if (end < 0) {
      out.features.add("unterminated");
      return src.length;
    }
    nested(src.slice(i + 1, end - 1));
    text += DYNAMIC;
    return end;
  };
  const readHeredocs = (i: number): number => {
    let index = i;
    for (const heredoc of heredocs) {
      let found = false;
      const body: string[] = [];
      while (index < src.length) {
        const lineEnd = src.indexOf("\n", index);
        const line = src.slice(index, lineEnd < 0 ? src.length : lineEnd);
        index = lineEnd < 0 ? src.length : lineEnd + 1;
        if ((heredoc.strip ? line.replace(/^\t+/, "") : line) === heredoc.delimiter) {
          found = true;
          break;
        }
        body.push(line);
      }
      if (!found) out.features.add("unterminated");
      if (!heredoc.quoted && /\$\(|`/.test(body.join("\n"))) out.features.add("dynamic_heredoc");
    }
    heredocs.length = 0;
    return index;
  };

  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t") {
      endWord();
      i++;
      continue;
    }
    if (ch === "\n") {
      endWord();
      i = readHeredocs(i + 1);
      flush();
      continue;
    }
    if (ch === "#" && !inWord) {
      const end = src.indexOf("\n", i);
      i = end < 0 ? src.length : end;
      continue;
    }
    if (ch === "\\") {
      if (src[i + 1] === "\n") {
        i += 2;
        continue;
      }
      inWord = true;
      quoted = true;
      text += src[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (ch === "'") {
      const end = src.indexOf("'", i + 1);
      inWord = true;
      quoted = true;
      if (end < 0) {
        out.features.add("unterminated");
        text += src.slice(i + 1);
        i = src.length;
        continue;
      }
      text += src.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      inWord = true;
      quoted = true;
      let j = i + 1;
      while (j < src.length && src[j] !== '"') {
        const c = src[j];
        if (c === "\\" && j + 1 < src.length) {
          const escaped = src[j + 1];
          if ("$`\"\\".includes(escaped)) text += escaped;
          else if (escaped !== "\n") text += c + escaped;
          j += 2;
        } else if (c === "$") j = expansion(j);
        else if (c === "`") j = backtick(j);
        else {
          text += c;
          j++;
        }
      }
      if (j >= src.length) out.features.add("unterminated");
      i = j + 1;
      continue;
    }
    if (ch === "$") {
      inWord = true;
      if (src[i + 1] === "'") {
        
        let j = i + 2;
        while (j < src.length && src[j] !== "'") j += src[j] === "\\" ? 2 : 1;
        if (j >= src.length) out.features.add("unterminated");
        quoted = true;
        text += DYNAMIC;
        i = j + 1;
        continue;
      }
      i = expansion(i);
      continue;
    }
    if (ch === "`") {
      inWord = true;
      i = backtick(i);
      continue;
    }
    if (OPERATOR_CHARS.has(ch)) {
      
      let fd: string | null = null;
      if ((ch === "<" || ch === ">") && inWord && !quoted && /^\d+$/.test(text)) {
        fd = text;
        text = "";
        inWord = false;
      }
      endWord();
      const two = src.slice(i, i + 2);
      const three = src.slice(i, i + 3);
      if ((ch === "<" || ch === ">") && src[i + 1] === "(") {
        const end = matchParen(src, i + 2);
        out.features.add("process_substitution");
        if (end < 0) {
          out.features.add("unterminated");
          i = src.length;
          continue;
        }
        nested(src.slice(i + 2, end - 1));
        inWord = true;
        text += DYNAMIC;
        i = end;
        continue;
      }
      if (two === "&&" || two === "||" || two === ";;" || two === "|&") {
        if (two === ";;") out.features.add("control_flow");
        flush();
        i += 2;
        continue;
      }
      if (ch === "&" && src[i + 1] === ">") {
        const operator = src[i + 2] === ">" ? "&>>" : "&>";
        pendingRedirect = { operator, fd: null, target: null };
        i += operator.length;
        continue;
      }
      if (ch === "&") {
        out.features.add("background");
        flush();
        i++;
        continue;
      }
      if (ch === "|" || ch === ";" || ch === "(" || ch === ")") {
        flush();
        i++;
        continue;
      }
      
      const operator =
        three === "<<<" || three === "<<-" ? three
        : ["<<", ">>", ">|", ">&", "<&", "<>"].includes(two) ? two
        : ch;
      pendingRedirect = { operator, fd, target: null };
      if (operator === "<<" || operator === "<<-") heredocNext = true;
      i += operator.length;
      continue;
    }
    if (!inWord && ch === "~" && home && (src[i + 1] === "/" || src[i + 1] === undefined || /[\s;&|)]/.test(src[i + 1]))) {
      inWord = true;
      text += home;
      i++;
      continue;
    }
    if (!inWord && ch === "~") {
      
      inWord = true;
      text += DYNAMIC;
      i++;
      continue;
    }
    if (ch === "*" || ch === "?" || ch === "[" || ch === "{") glob = true;
    inWord = true;
    text += ch;
    i++;
  }
  endWord();
  if (heredocs.length) readHeredocs(src.length);
  flush();
}


export function globPrefix(word: string): string {
  const index = word.search(/[*?[{]/);
  if (index < 0) return word;
  const prefix = word.slice(0, index);
  const slash = prefix.lastIndexOf("/");
  return slash < 0 ? "." : prefix.slice(0, slash + 1) || "/";
}
