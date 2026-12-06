import { useCallback, useState } from "react";
import { t, type Locale } from "../../shared/lib/i18n";
import { highlightCode, unwrapCodeHtml } from "../../shared/lib/file-code-highlight";
import { truncateShellOutput } from "./shellCommandIo";

export function ShellCommandHighlight({ command }: { command: string }) {
  const [html, setHtml] = useState<string | null>(null);
  
  
  
  const attach = useCallback((node: HTMLPreElement | null) => {
    if (!node) return undefined;
    let cancelled = false;
    setHtml(null);
    void highlightCode(command, "command.sh").then((marked) => {
      if (cancelled) return;
      const inner = unwrapCodeHtml(marked);
      setHtml(inner || null);
    });
    return () => {
      cancelled = true;
    };
  }, [command]);
  return (
    <pre ref={attach} className="bui-tool-shell-command">
      <span className="bui-tool-shell-prompt" aria-hidden="true">
        ${" "}
      </span>
      {html ? (
        <code dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <code>{command}</code>
      )}
    </pre>
  );
}

export function ShellCommandDetails({
  command,
  output,
  locale,
}: {
  command: string;
  output: string;
  locale: Locale;
}) {
  if (!command && !output) return null;
  const clipped = truncateShellOutput(output);
  const note = clipped.truncated
    ? t(locale, "activityToolOutputClipped", {
        shown: clipped.shownLines,
        total: clipped.totalLines,
      })
    : null;
  return (
    <div className="bui-tool-shell">
      {command ? <ShellCommandHighlight command={command} /> : null}
      {clipped.text ? <pre className="bui-tool-shell-output">{clipped.text}</pre> : null}
      {note ? <div className="bui-tool-shell-note">{note}</div> : null}
    </div>
  );
}
