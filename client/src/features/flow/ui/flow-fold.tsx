import { useMemo, useState, type ReactNode } from "react";
import { useLocale } from "../../../shared/hooks/useLocale";


export const FLOW_FOLD_LIMIT = 200;

const segmenter: Intl.Segmenter | null =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

export interface FoldedText {
  
  folded: boolean;
  head: string;
}








export function foldText(text: string, limit: number = FLOW_FOLD_LIMIT, markdown = false): FoldedText {
  if (text.length <= limit) return { folded: false, head: text };
  const chars: string[] = [];
  const segments = segmenter ? segmenter.segment(text) : text;
  for (const segment of segments) {
    chars.push(typeof segment === "string" ? segment : segment.segment);
    if (chars.length > limit) break;
  }
  if (chars.length <= limit) return { folded: false, head: text };
  chars.pop();
  let head = `${chars.join("").trimEnd()}…`;
  if (markdown) {
    const fences = head.split("\n").filter((line) => /^\s*(?:`{3,}|~{3,})/.test(line)).length;
    if (fences % 2 === 1) head = `${head}\n\`\`\``;
  }
  return { folded: true, head };
}






export function FoldableText({
  text,
  render,
  expandedContent,
}: {
  text: string;
  render?: (content: string) => ReactNode;
  expandedContent?: ReactNode;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const fold = useMemo(() => foldText(text, FLOW_FOLD_LIMIT, Boolean(render)), [text, render]);
  const show = (content: string) => (render ? render(content) : <span className="flow-fold-text">{content}</span>);
  if (!fold.folded && !expandedContent) return <>{show(text)}</>;
  return (
    <>
      {show(open ? text : fold.head)}
      {open && expandedContent}
      <button
        type="button"
        className="flow-fold-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {t(open ? "flowFoldCollapse" : "flowFoldExpand")}
      </button>
    </>
  );
}
