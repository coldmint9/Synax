import { useMemo, type ReactNode } from "react";
import type { Components } from "react-markdown";
import { FileTypeIcon } from "../../agent-workspace/FileTypeIcon";
import { parseFileLink, resolveDocumentLink, type FileLinkTarget } from "../../agent-workspace/fileLink";
import { openExternalUrl } from "../../../shared/lib/external-browser";
import { MarkdownRenderer } from "../../../shared/ui/markdown/MarkdownRenderer";


const BROWSER_SCHEME = /^https?:/i;
















export function FlowAnchor({ href, children, openFile }: {
  href?: string;
  children?: ReactNode;
  openFile?: (target: FileLinkTarget) => void;
}) {
  const raw = (href ?? "").trim();

  if (BROWSER_SCHEME.test(raw)) {
    return (
      <a
        href={raw}
        className="flow-ext-link"
        onClick={(event) => {
          event.preventDefault();
          void openExternalUrl(raw).catch(() => undefined);
        }}
      >
        {children}
      </a>
    );
  }

  const documentLink = openFile && raw ? resolveDocumentLink(raw) : null;
  const target = documentLink?.kind === "file" ? documentLink.target : raw ? parseFileLink(raw, undefined) : null;
  if (target) {
    const title = target.line ? `${target.path}:${target.line}` : target.path;
    const chip = <><FileTypeIcon path={target.path} className="flow-file-ref-icon" />{children}</>;
    if (openFile) return (
      <button
        type="button"
        className="flow-file-ref flow-file-ref-action"
        title={title}
        data-flow-file-link={target.path}
        onClick={() => openFile(target)}
      >
        {chip}
      </button>
    );
    return (
      <span
        className="flow-file-ref"
        title={title}
        data-flow-file-link={target.path}
      >
        {chip}
      </span>
    );
  }

  return <span className="flow-dead-link">{children}</span>;
}


const FLOW_MARKDOWN_COMPONENTS: Components = { a: FlowAnchor };

export function FlowMarkdown({ content, className, openFile }: {
  content: string;
  className?: string;
  openFile?: (target: FileLinkTarget) => void;
}) {
  const components = useMemo<Components>(() => openFile
    ? { a: ({ href, children }) => <FlowAnchor href={href} openFile={openFile}>{children}</FlowAnchor> }
    : FLOW_MARKDOWN_COMPONENTS, [openFile]);
  return <MarkdownRenderer className={className} content={content} components={components} />;
}
