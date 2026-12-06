










function readEscape(text: string, start: number): { end: number; final?: string; params?: string } {
  const intro = text[start + 1];
  
  if (intro === "[") {
    let index = start + 2;
    while (index < text.length && !/[\x40-\x7e]/.test(text[index]!)) index += 1;
    return {
      end: Math.min(index + 1, text.length),
      final: text[index],
      params: text.slice(start + 2, index),
    };
  }
  
  if (intro === "]" || intro === "P" || intro === "X" || intro === "^" || intro === "_") {
    let index = start + 2;
    while (
      index < text.length &&
      text[index] !== "\x07" &&
      !(text[index] === "\x1b" && text[index + 1] === "\\")
    )
      index += 1;
    return { end: text[index] === "\x1b" ? index + 2 : index + 1 };
  }
  
  return { end: Math.min(start + 2, text.length) };
}








export function terminalPlainLine(raw: string): string {
  const chars: string[] = [];
  let column = 0;
  let index = 0;
  while (index < raw.length) {
    const char = raw[index]!;
    if (char === "\x1b") {
      const escape = readEscape(raw, index);
      const count = escape.params ? Number.parseInt(escape.params, 10) : Number.NaN;
      const steps = Number.isNaN(count) ? 1 : count;
      if (escape.final === "K" || escape.final === "J") {
        
        if (escape.params === "" || escape.params === "0") chars.length = column;
      } else if (escape.final === "D") {
        column = Math.max(0, column - steps);
      } else if (escape.final === "C") {
        column += steps;
      } else if (escape.final === "G") {
        column = Math.max(0, steps - 1);
      }
      index = escape.end;
      continue;
    }
    if (char === "\r") {
      column = 0;
      index += 1;
      continue;
    }
    if (char === "\b") {
      column = Math.max(0, column - 1);
      index += 1;
      continue;
    }
    if (char === "\t" || (char >= "\x20" && char !== "\x7f")) {
      chars[column] = char;
      column += 1;
      index += 1;
      continue;
    }
    
    index += 1;
  }
  return chars.join("").replace(/\s+$/, "");
}






export function terminalTailLines(lines: readonly string[], limit: number): string[] {
  const plain: string[] = [];
  for (const line of lines) {
    const text = terminalPlainLine(line);
    if (text) plain.push(text);
  }
  return plain.slice(-limit);
}
