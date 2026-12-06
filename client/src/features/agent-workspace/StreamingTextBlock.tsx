import { hideVisualizationSource } from "./visualizationTranscript";
import { memo, useCallback, useRef } from "react";
import { paintFirstToken } from "../../adapters/transport/firstTokenTiming";
import { BufferedMarkdown } from "./BufferedMarkdown";
import { hasVisualization } from "../../../../services/local-node/modules/agent-runtime/visualization-protocol";
import { VisualizationLoading } from "../visualizations/VisualizationLoading";
import { useStreamingTextRef } from "./useStreamingText";

interface Props {
  text: string;
  stepId?: string;
  isStreaming: boolean;
  markdown?: boolean;
  startDelayMs?: number;
}

const PARAGRAPH_CLASS = "session-text-paragraph";
const CURSOR_MARKER = "session-stream-cursor";
const CURSOR_CLASS =
  `${CURSOR_MARKER} inline-block w-0.5 h-[1em] bg-foreground/60 animate-pulse ml-0.5 align-text-bottom`;
const LINE_CLASS = "session-line";
const LIVE_LINE_CLASS = "session-line session-line--live";
const LIVE_LINE_MARKER = "session-line--live";

interface PlainParagraph {
  lines: string[];
  
  live?: string;
}


function splitPlainParagraphs(landed: string, live: string): PlainParagraph[] {
  const body = landed.replace(/\n+$/, "");
  const paragraphs: PlainParagraph[] = body.trim()
    ? body.split(/\n{2,}/).map((block) => ({ lines: block.split("\n") }))
    : [];
  if (!live) return paragraphs;
  
  if (!paragraphs.length || /\n[ \t]*\n$/.test(landed)) paragraphs.push({ lines: [] });
  paragraphs[paragraphs.length - 1].live = live;
  return paragraphs;
}


function setLineText(line: HTMLElement, value: string): void {
  const node = line.firstChild;
  if (node && node.nodeType === Node.TEXT_NODE) {
    if ((node as Text).data !== value) (node as Text).data = value;
  } else {
    line.textContent = value;
  }
}










function paintPlainParagraphs(
  host: HTMLElement,
  visible: string,
  streaming: boolean,
  openLine: string,
): void {
  const paragraphs = splitPlainParagraphs(visible, streaming ? openLine : "");
  while (host.children.length > paragraphs.length) host.lastElementChild!.remove();
  for (let index = 0; index < paragraphs.length; index += 1) {
    let paragraph = host.children[index] as HTMLElement | undefined;
    if (!paragraph) {
      paragraph = document.createElement("p");
      paragraph.className = PARAGRAPH_CLASS;
      host.append(paragraph);
    }
    paintPlainParagraph(paragraph, paragraphs[index], streaming);
  }
}

function paintPlainParagraph(
  paragraph: HTMLElement,
  block: PlainParagraph,
  streaming: boolean,
): void {
  let drawn = Number(paragraph.dataset.lines ?? "0");
  
  
  if (drawn > block.lines.length) {
    paragraph.replaceChildren();
    drawn = 0;
  }
  let live = paragraph.querySelector<HTMLElement>(`.${LIVE_LINE_MARKER}`);
  let caret = paragraph.querySelector<HTMLElement>(`.${CURSOR_MARKER}`);
  const reference = live ?? caret ?? null;

  while (drawn < block.lines.length) {
    const line = document.createElement("span");
    line.className = LINE_CLASS;
    line.dataset.lineLanded = "";
    line.append(document.createTextNode(block.lines[drawn]));
    
    
    if (drawn > 0) paragraph.insertBefore(document.createTextNode("\n"), reference);
    paragraph.insertBefore(line, reference);
    drawn += 1;
  }
  paragraph.dataset.lines = String(drawn);

  if (block.live !== undefined) {
    if (!live) {
      live = document.createElement("span");
      live.className = LIVE_LINE_CLASS;
      live.append(document.createTextNode(""));
    }
    setLineText(live, block.live);
    paragraph.insertBefore(live, caret);
  } else if (live) {
    live.remove();
    live = null;
  }

  if (streaming) {
    if (!caret) {
      caret = document.createElement("span");
      caret.className = CURSOR_CLASS;
    }
    if (paragraph.lastChild !== caret) paragraph.append(caret);
  } else if (caret) {
    caret.remove();
  }
}

export const StreamingTextBlock = memo(function StreamingTextBlock({
  text,
  stepId,
  isStreaming,
  markdown = false,
  startDelayMs = 0,
}: Props) {
  const containsVisualization = isStreaming && hasVisualization(text);
  text = hideVisualizationSource(text, isStreaming);
  
  
  const firstToken = useRef<{
    stepId: string | null;
    painted: boolean;
    first: number;
    second: number;
  }>({ stepId: null, painted: false, first: 0, second: 0 });

  const observeFirstToken = useCallback((node: HTMLDivElement | null) => {
    if (!node || !stepId) return undefined;
    const state = firstToken.current;
    if (state.stepId !== stepId) {
      if (state.first) cancelAnimationFrame(state.first);
      if (state.second) cancelAnimationFrame(state.second);
      state.stepId = stepId;
      state.painted = false;
      state.first = 0;
      state.second = 0;
    }
    if (state.painted) return undefined;
    const check = () => {
      if (state.painted || state.first || !node.textContent?.trim()) return;
      state.painted = true;
      observer.disconnect();
      state.first = requestAnimationFrame(() => {
        state.second = requestAnimationFrame(() => {
          state.first = 0;
          state.second = 0;
          paintFirstToken(stepId);
        });
      });
    };
    const observer = new MutationObserver(check);
    
    observer.observe(node, { subtree: true, childList: true, characterData: true });
    check();
    return () => {
      observer.disconnect();
      if (state.first) cancelAnimationFrame(state.first);
      if (state.second) cancelAnimationFrame(state.second);
      state.first = 0;
      state.second = 0;
    };
  }, [stepId]);

  const openLine = isStreaming ? text.slice(text.lastIndexOf("\n") + 1) : "";
  const paint = (host: HTMLElement, visible: string) => {
    paintPlainParagraphs(host, visible, isStreaming, openLine);
  };
  
  const textRef = useStreamingTextRef(text, isStreaming && !markdown, true, paint, "line");

  if (!text && !isStreaming) return null;

  if (markdown) {
    return (
      <div
        key="markdown"
        ref={observeFirstToken}
        data-stream-text-step={stepId}
        data-line-stream={isStreaming ? "true" : undefined}
      >
        <BufferedMarkdown
          content={text}
          isStreaming={isStreaming}
          startDelayMs={startDelayMs}
          className="feed-prose"
        />
        {containsVisualization && <VisualizationLoading />}
      </div>
    );
  }

  return (
    <div
      key="plain"
      ref={(node) => {
        const detachText = textRef(node);
        const detachTiming = observeFirstToken(node);
        return () => {
          detachText?.();
          detachTiming?.();
        };
      }}
      data-stream-text-step={stepId}
      data-line-stream={isStreaming ? "true" : undefined}
      className="agent-conversation-copy leading-[1.75] text-foreground whitespace-pre-wrap"
    />
  );
});
