























export interface MarkdownBlockSplit {
  
  blocks: string[];
  
  open: string;
}


const OPEN_FENCE = /^[ \t]*(`{3,}|~{3,})/;

const CLOSE_FENCE = /^[ \t]*(`{3,}|~{3,})[ \t\r]*$/;
const BLANK_LINE = /^[ \t\r]*$/;

const MATH_OPEN = /^ {0,3}\$\$/;

const LIST_ITEM = /^[ \t]{0,3}(?:[-+*]|\d+[.)])(?:[ \t]|$)/;

const QUOTE_LINE = /^ {0,3}>/;

const HTML_LINE = /^ {0,3}</;







const REFERENCE_DEFINITION =
  /^[ \t]*(?:\[[^\]\r\n]+\]|\[\^[^\]\r\n]+\]):/;
const CONTAINER_PREFIX = /^(?: {0,3}>[ \t]?| {0,3}(?:[-+*]|\d+[.)])[ \t]+)/;

interface Fence {
  marker: string;
  length: number;
}


function trimTrailingNewline(text: string): string {
  if (text.endsWith("\r\n")) return text.slice(0, -2);
  if (text.endsWith("\n")) return text.slice(0, -1);
  return text;
}


function leadingIndent(line: string): number {
  let width = 0;
  for (const character of line) {
    if (character === " ") width += 1;
    else if (character === "\t") width += 4;
    else break;
  }
  return width;
}






function hasReferenceDefinition(content: string): boolean {
  let fence: Fence | null = null;
  for (const line of content.split(/\r?\n/)) {
    if (fence) {
      const close = CLOSE_FENCE.exec(line);
      if (close && close[1][0] === fence.marker && close[1].length >= fence.length) {
        fence = null;
      }
      continue;
    }
    const open = OPEN_FENCE.exec(line);
    if (open) {
      fence = { marker: open[1][0], length: open[1].length };
      continue;
    }
    let candidate = line;
    for (;;) {
      const next = candidate.replace(CONTAINER_PREFIX, "");
      if (next === candidate) break;
      candidate = next;
    }
    if (REFERENCE_DEFINITION.test(candidate)) return true;
  }
  return false;
}







function isSimpleLine(line: string): boolean {
  
  if (leadingIndent(line) >= 4) return false;
  return (
    !LIST_ITEM.test(line) &&
    !QUOTE_LINE.test(line) &&
    !HTML_LINE.test(line) &&
    !MATH_OPEN.test(line)
  );
}

export function splitMarkdownBlocks(content: string): MarkdownBlockSplit {
  const blocks: string[] = [];
  if (!content) return { blocks, open: "" };
  
  
  
  if (hasReferenceDefinition(content)) return { blocks, open: content };

  let fence: Fence | null = null;
  
  let blockStart = 0;
  
  let blockOpen = false;
  
  let blockSimple = true;
  
  let blankStart = -1;

  const completeBlockAt = (boundary: number) => {
    const block = trimTrailingNewline(content.slice(blockStart, boundary));
    if (block) blocks.push(block);
  };

  
  for (let lineStart = 0; lineStart < content.length; ) {
    const newline = content.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? content.length : newline;
    const line = content.slice(lineStart, lineEnd);

    if (fence) {
      
      const close = CLOSE_FENCE.exec(line);
      if (close && close[1][0] === fence.marker && close[1].length >= fence.length) {
        fence = null;
      }
    } else if (BLANK_LINE.test(line)) {
      if (blankStart === -1) blankStart = lineStart;
    } else {
      if (!blockOpen) {
        
        blockStart = lineStart;
        blockOpen = true;
        blockSimple = isSimpleLine(line);
      } else if (blankStart !== -1 && blockSimple) {
        
        
        completeBlockAt(blankStart);
        blockStart = lineStart;
        blockSimple = isSimpleLine(line);
      } else {
        
        
        
        blockSimple = blockSimple && isSimpleLine(line);
      }
      blankStart = -1;

      const open = OPEN_FENCE.exec(line);
      if (open) {
        fence = { marker: open[1][0], length: open[1].length };
      }
    }

    if (newline === -1) break;
    lineStart = newline + 1;
  }

  
  
  
  if (blankStart !== -1) {
    if (blockOpen && !blockSimple) return { blocks, open: content.slice(blockStart) };
    completeBlockAt(blankStart);
    return { blocks, open: "" };
  }
  return { blocks, open: content.slice(blockStart) };
}
