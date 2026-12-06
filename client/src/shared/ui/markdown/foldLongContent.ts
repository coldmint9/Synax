













export interface FoldLimits {
  
  maxLines: number;
  
  maxChars: number;
}

export interface FoldedContent {
  
  head: string;
  hiddenLines: number;
  hiddenChars: number;
  folded: boolean;
}


export const CODE_FOLD_LIMITS: FoldLimits = { maxLines: 200, maxChars: 12000 };


export function foldCode(
  content: string,
  limits: FoldLimits = CODE_FOLD_LIMITS,
): FoldedContent {
  const lines = content.split("\n");
  if (lines.length <= limits.maxLines && content.length <= limits.maxChars)
    return { head: content, hiddenLines: 0, hiddenChars: 0, folded: false };
  let keptLines = Math.min(lines.length, limits.maxLines);
  let head = lines.slice(0, keptLines).join("\n");
  if (head.length > limits.maxChars) {
    
    const budgeted = head.slice(0, limits.maxChars);
    const lastBreak = budgeted.lastIndexOf("\n");
    head = lastBreak > 0 ? budgeted.slice(0, lastBreak) : budgeted;
    keptLines = head.split("\n").length;
  }
  return {
    head,
    hiddenLines: lines.length - keptLines,
    hiddenChars: content.length - head.length,
    folded: true,
  };
}


export function isLongCode(
  content: string,
  limits: FoldLimits = CODE_FOLD_LIMITS,
): boolean {
  return foldCode(content, limits).folded;
}
