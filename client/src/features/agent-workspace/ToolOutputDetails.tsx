import { useCallback, useState } from "react";
import { ShellCommandHighlight } from "./ShellCommandDetails";
import { cachedReadHighlight, highlightReadBody } from "./readHighlight";
import type { ToolOutputCard } from "./toolOutputView";










function HighlightedBody({ text, path }: { text: string; path: string }) {
  
  
  const [painted, setPainted] = useState(() => {
    const html = cachedReadHighlight(path, text);
    return html ? { text, html } : null;
  });
  const html = painted && painted.text === text ? painted.html : null;
  const attach = useCallback(
    (node: HTMLPreElement | null) => {
      if (!node || html) return undefined;
      let cancelled = false;
      void highlightReadBody(path, text).then((marked) => {
        if (!cancelled && marked) setPainted({ text, html: marked });
      });
      return () => {
        cancelled = true;
      };
    },
    [html, path, text],
  );
  return (
    <pre ref={attach} className="bui-tool-shell-output" data-highlight={html ? "true" : undefined}>
      {html ? <code dangerouslySetInnerHTML={{ __html: html }} /> : text}
    </pre>
  );
}










export function ToolOutputDetails({ card }: { card: ToolOutputCard }) {
  return (
    <div className="bui-tool-shell" data-variant={card.kind}>
      {card.headline ? (
        card.kind === "search" ? (
          <ShellCommandHighlight command={card.headline} />
        ) : (
          <pre className="bui-tool-shell-command">
            <code>{card.headline}</code>
          </pre>
        )
      ) : null}
      {card.text ? (
        card.kind === "read" || card.kind === "code" ? (
          <HighlightedBody
            text={card.text}
            path={card.kind === "code" ? "program.js" : card.path || card.headline}
          />
        ) : (
          <pre className="bui-tool-shell-output">{card.text}</pre>
        )
      ) : null}
      {card.output ? (
        <pre className="bui-tool-shell-output" data-band="result">
          {card.output}
        </pre>
      ) : null}
      {card.note ? <div className="bui-tool-shell-note">{card.note}</div> : null}
    </div>
  );
}
