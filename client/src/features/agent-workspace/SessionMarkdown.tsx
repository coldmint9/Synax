import type { Components, UrlTransform } from "react-markdown";
import { useWorkspaceMarkdownImages } from "./WorkspaceMarkdownImage";
import { memo, useCallback, useMemo, type ReactNode } from "react";
import { parseFileLink, type FileLinkTarget } from "./fileLink";
import { FileTypeIcon } from "./FileTypeIcon";
import { openFileLinkTarget } from "./fileLinkOpen";
import { useTranscriptSession } from "./SessionTranscriptContext";
import { MarkdownRenderer } from "../../shared/ui/markdown/MarkdownRenderer";

interface Props {
  content: string;
  className?: string;
  

  tail?: ReactNode;
}









function useMarkdownComponents(): Components {
  const { sessionId, workspacePath, roots } = useTranscriptSession();

  const openTarget = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>, target: FileLinkTarget) => {
      if (!sessionId || event.defaultPrevented) return;
      event.preventDefault();
      void openFileLinkTarget(sessionId, target);
    },
    [sessionId],
  );

  return useMemo(
    () => ({
      a({ href, children, node: _node, ...props }) {
        const target = parseFileLink(href, undefined, workspacePath, roots);

        if (!target) {
          return (
            <a {...props} href={href} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          );
        }

        return (
          <a
            {...props}
            href={href}
            title={target.line ? `${target.path}:${target.line}` : target.path}
            data-transcript-file-link={target.path}
            className="transcript-file-link"
            onClick={(event) => openTarget(event, target)}
          >
            <FileTypeIcon
              path={target.path}
              className="transcript-file-link-icon"
            />
            {children}
          </a>
        );
      },
    }),
    [openTarget, workspacePath, roots],
  );
}

export const SessionMarkdown = memo(function SessionMarkdown({
  content,
  className = "feed-prose",
  tail,
}: Props) {
  const markdownComponents = useMarkdownComponents();
  const scope = useTranscriptSession();
  const { workspacePath, roots } = scope;
  const images = useWorkspaceMarkdownImages(scope);
  const components = useMemo(
    () => ({ ...markdownComponents, ...images.components }),
    [markdownComponents, images.components],
  );
  const urlTransform: UrlTransform = useCallback(
    (url, key, node) =>
      key === "href" && parseFileLink(url, undefined, workspacePath, roots)
        ? url
        : images.urlTransform(url, key, node),
    [workspacePath, roots, images.urlTransform],
  );
  return (
    <MarkdownRenderer
      content={content}
      className={className}
      tail={tail}
      components={components}
      urlTransform={urlTransform}
    />
  );
});
