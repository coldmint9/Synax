import ReactMarkdown from "react-markdown";
import { memo, useMemo } from "react";
import type { ReactNode } from "react";
import type { Components, Options, UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { MarkdownImage } from "./MarkdownImage";
import { renderMarkdownPre } from "./MarkdownCodeBlock";






type MarkdownPluginList = NonNullable<Options["remarkPlugins"]>;

export const sharedMarkdownComponents: Components = {
  pre({ children }) {
    return renderMarkdownPre(children);
  },
  table({ children, node: _node, ...props }) {
    return (
      <div className="markdown-table-scroll" role="region" aria-label="表格" tabIndex={0}>
        <table {...props}>{children}</table>
      </div>
    );
  },
  code({ className, children, node: _node, ...props }) {
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
  img({ src, alt, title }) {
    return (
      <MarkdownImage src={src} alt={alt ?? ""} title={title ?? undefined} />
    );
  },
};

const BASE_REMARK_PLUGINS: MarkdownPluginList = [remarkGfm, remarkMath];
const BASE_REHYPE_PLUGINS: MarkdownPluginList = [rehypeKatex];

interface Props {
  content: string;
  className?: string;
  components?: Components;
  remarkPlugins?: MarkdownPluginList;
  rehypePlugins?: MarkdownPluginList;
  conversationClass?: boolean;
  imageResolver?: (src: string) => string;
  urlTransform?: UrlTransform;
  
  tail?: ReactNode;
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  className = "feed-prose",
  components,
  remarkPlugins,
  rehypePlugins,
  conversationClass = true,
  imageResolver,
  urlTransform,
  tail,
}: Props) {
  const rootClassName = conversationClass
    ? `agent-conversation-copy ${className}`
    : className;
  const resolvedRemarkPlugins = useMemo(
    () => (remarkPlugins?.length ? [...BASE_REMARK_PLUGINS, ...remarkPlugins] : BASE_REMARK_PLUGINS),
    [remarkPlugins],
  );
  const resolvedRehypePlugins = useMemo(
    () => (rehypePlugins?.length ? [...BASE_REHYPE_PLUGINS, ...rehypePlugins] : BASE_REHYPE_PLUGINS),
    [rehypePlugins],
  );
  const resolvedComponents = useMemo<Components>(
    () =>
      !imageResolver && !components
        ? sharedMarkdownComponents
        : {
            ...sharedMarkdownComponents,
            ...(imageResolver ? { img: ({ src, alt, title }) => <MarkdownImage src={imageResolver(src ?? "")} alt={alt ?? ""} title={title ?? undefined} /> } : {}),
            ...components,
          },
    [components, imageResolver],
  );

  return (
    <div className={rootClassName}>
      <MarkdownDocument
        content={content}
        urlTransform={urlTransform}
        remarkPlugins={resolvedRemarkPlugins}
        rehypePlugins={resolvedRehypePlugins}
        components={resolvedComponents}
      />
      {tail}
    </div>
  );
});


const MarkdownDocument = memo(function MarkdownDocument({
  content,
  urlTransform,
  remarkPlugins,
  rehypePlugins,
  components,
}: {
  content: string;
  urlTransform?: UrlTransform;
  remarkPlugins: MarkdownPluginList;
  rehypePlugins: MarkdownPluginList;
  components: Components;
}) {
  return (
    <ReactMarkdown
      urlTransform={urlTransform}
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {content}
    </ReactMarkdown>
  );
});
