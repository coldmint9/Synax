import { memo, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { SessionMarkdown } from "./SessionMarkdown";
import { MarkdownCodeFrame } from "../../shared/ui/markdown/MarkdownCodeFrame";
import { warmTextFonts } from "../../shared/lib/textFonts";
import { useStreamingText } from "./useStreamingText";
import { InkTail } from "./InkTail";
import { splitMarkdownBlocks } from "./streamingMarkdownBlocks";

function splitUnclosedFence(content: string): {
  stable: string;
  pending: string;
} {
  const fence = /^\s*(`{3,}|~{3,})[^\n]*$/gm;
  let openStart = -1;
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = fence.exec(content))) {
    if (count % 2 === 0) openStart = match.index;
    count += 1;
  }

  return count % 2 === 1 && openStart >= 0
    ? { stable: content.slice(0, openStart), pending: content.slice(openStart) }
    : { stable: content, pending: "" };
}









const MarkdownBlock = memo(function MarkdownBlock({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  return (
    <div className="session-markdown-block">
      <SessionMarkdown content={content} className={className} />
    </div>
  );
});

interface ReleaseState {
  released: boolean;
  target: number;
  timer: ReturnType<typeof setTimeout> | null;
  notify: (() => void) | null;
}







function useDelayedRelease(startDelayMs: number): boolean {
  const stateRef = useRef<ReleaseState | null>(null);
  if (!stateRef.current) {
    stateRef.current = {
      released: startDelayMs <= 0,
      target: startDelayMs,
      timer: null,
      notify: null,
    };
  }
  const state = stateRef.current;
  if (state.target !== startDelayMs) {
    
    
    state.target = startDelayMs;
    state.released = startDelayMs <= 0;
  }
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      state.notify = onStoreChange;
      if (state.released) {
        return () => {
          if (state.notify === onStoreChange) state.notify = null;
        };
      }
      state.timer = setTimeout(() => {
        state.timer = null;
        state.released = true;
        state.notify?.();
      }, state.target);
      return () => {
        if (state.notify === onStoreChange) state.notify = null;
        if (state.timer !== null) {
          clearTimeout(state.timer);
          state.timer = null;
        }
      };
    },
    [state, startDelayMs],
  );
  return useSyncExternalStore(subscribe, () => state.released, () => state.released);
}

export function BufferedMarkdown({
  content,
  isStreaming,
  className = "feed-prose",
  startDelayMs = 0,
}: {
  content: string;
  isStreaming: boolean;
  className?: string;
  startDelayMs?: number;
}) {
  const released = useDelayedRelease(startDelayMs);

  
  
  
  
  const warmRef = (node: HTMLSpanElement | null) => {
    if (node && released) warmTextFonts(content);
  };

  const revealed = released ? content : "";
  const visible = useStreamingText(revealed, isStreaming && released);
  
  
  const openLine = isStreaming && released
    ? revealed.slice(revealed.lastIndexOf("\n") + 1)
    : "";
  const fenceSplit = isStreaming ? splitUnclosedFence(visible) : null;
  const fencePending = Boolean(fenceSplit && fenceSplit.pending);
  const { stable, pending } = fencePending
    ? fenceSplit!
    : { stable: visible, pending: "" };
  const pendingFence = fencePending
    ? /^\s*(?:`{3,}|~{3,})([^\n]*)\n?/.exec(pending)
    : null;

  
  
  const tail = useMemo(
    () =>
      openLine && !fencePending ? <InkTail text={openLine} animate={false} /> : null,
    [openLine, fencePending],
  );

  
  
  
  
  
  const streamedRef = useRef(false);
  if (isStreaming) streamedRef.current = true;
  const keepSplit = isStreaming || streamedRef.current;

  
  
  
  
  const split = useMemo(
    () => (keepSplit ? splitMarkdownBlocks(stable) : null),
    [keepSplit, stable],
  );
  const open = split ? split.open : stable;

  
  
  
  
  
  const openRoot =
    open || tail ? (
      <SessionMarkdown
        key="open"
        content={open}
        className={split ? `${className} session-markdown-open` : className}
        tail={tail}
      />
    ) : null;

  return (
    <>
      {split ? (
        <div className="session-markdown-stream">
          {split.blocks.map((block, index) => (
            <MarkdownBlock key={index} content={block} className={className} />
          ))}
          {openRoot}
        </div>
      ) : (
        openRoot
      )}
      {pending && fencePending && (
        <MarkdownCodeFrame language={pendingFence?.[1].trim().split(/\s+/)[0]?.toLowerCase()}>
        <pre className="markdown-stream-pending agent-conversation-copy">
          <code>{pending.slice(pendingFence?.[0].length ?? 0) + openLine}</code>
        </pre>
        </MarkdownCodeFrame>
      )}
      <span ref={warmRef} hidden aria-hidden="true" />
    </>
  );
}
