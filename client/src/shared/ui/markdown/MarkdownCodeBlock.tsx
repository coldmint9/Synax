import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { MarkdownCodeFrame } from "./MarkdownCodeFrame";
import { FoldedCodeBlock } from "./FoldedCodeBlock";
import { isLongCode } from "./foldLongContent";
import { MermaidBlock } from "./MermaidBlock";
import { ShikiCodeBlock } from "./ShikiCodeBlock";

const TREE_LANGUAGES = new Set([
  "tree",
  "ascii",
  "ascii-tree",
  "directory-tree",
]);

export interface MarkdownCodeBlockOptions {
  renderTree?: (code: string) => ReactElement;
  renderPlain?: (code: string) => ReactElement;
  isTree?: (code: string) => boolean;
  isBlock?: boolean;
}

export function renderMarkdownPre(
  children: ReactNode,
  options: MarkdownCodeBlockOptions = {},
) {
  const child = Children.toArray(children)[0];
  if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) {
    return <pre>{children}</pre>;
  }
  const language = /language-([^\s]+)/.exec(child.props.className ?? "")?.[1];
  const code = String(child.props.children ?? "").replace(/\n$/, "");
  return renderMarkdownCodeBlock(code, language, { ...options, isBlock: true });
}


export function renderMarkdownCodeBlock(
  code: string,
  language: string | undefined,
  options: MarkdownCodeBlockOptions = {},
): ReactElement | null {
  const normalized = language?.toLowerCase();
  if (normalized === "mermaid") return <MermaidBlock code={code} />;

  if (
    normalized &&
    !TREE_LANGUAGES.has(normalized) &&
    normalized !== "text" &&
    normalized !== "plaintext"
  ) {
    
    return (
      <MarkdownCodeFrame language={normalized}>
        {isLongCode(code) ? (
          <FoldedCodeBlock code={code} />
        ) : (
          <ShikiCodeBlock code={code} language={normalized} />
        )}
      </MarkdownCodeFrame>
    );
  }

  if (
    (normalized && TREE_LANGUAGES.has(normalized)) ||
    options.isTree?.(code)
  ) {
    return (
      <MarkdownCodeFrame language={normalized ?? "tree"}>
        {options.renderTree?.(code) ?? (
          <pre>
            <code>{code}</code>
          </pre>
        )}
      </MarkdownCodeFrame>
    );
  }

  if (
    normalized === "text" ||
    normalized === "plaintext" ||
    code.includes("\n") || options.isBlock
  ) {
    return (
      <MarkdownCodeFrame language={normalized}>
        {options.renderPlain?.(code) ?? (
          <pre>
            <code>{code}</code>
          </pre>
        )}
      </MarkdownCodeFrame>
    );
  }

  return null;
}
