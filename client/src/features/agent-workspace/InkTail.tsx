import {
  Fragment,
  memo,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  advanceInkClock,
  createInkClock,
  isInkSettled,
  type InkClock,
} from "./inkTimeline";











const HEADING = /^(#{1,6})[ \t]+/;
const HEADING_ONLY = /^#{1,6}$/;
const BULLET = /^[-*+][ \t]+/;
const BULLET_ONLY = /^[-*+]$/;
const ORDERED = /^(\d{1,3})[.)][ \t]+/;
const ORDERED_ONLY = /^\d{1,3}[.)]$/;
const QUOTE = /^>[ \t]?/;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

type TailTag = "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote";

export interface TailLine {
  tag: TailTag;
  
  offset: number;
  
  marker?: string;
  
  empty?: boolean;
}


export function readTailLine(text: string): TailLine {
  const heading = HEADING.exec(text);
  if (heading) {
    const offset = heading[0].length;
    if (text.length <= offset) return { tag: "p", offset, empty: true };
    return { tag: `h${heading[1].length}` as TailTag, offset };
  }
  if (HEADING_ONLY.test(text)) return { tag: "p", offset: text.length, empty: true };

  const bullet = BULLET.exec(text);
  if (bullet) {
    const offset = bullet[0].length;
    if (text.length <= offset) return { tag: "p", offset, marker: "•", empty: true };
    return { tag: "p", offset, marker: "•" };
  }
  if (BULLET_ONLY.test(text)) {
    return { tag: "p", offset: text.length, marker: "•", empty: true };
  }

  const ordered = ORDERED.exec(text);
  if (ordered) {
    const offset = ordered[0].length;
    const marker = `${ordered[1]}.`;
    if (text.length <= offset) return { tag: "p", offset, marker, empty: true };
    return { tag: "p", offset, marker };
  }
  if (ORDERED_ONLY.test(text)) {
    return { tag: "p", offset: text.length, marker: text.trim(), empty: true };
  }

  const quote = QUOTE.exec(text);
  if (quote) return { tag: "blockquote", offset: quote[0].length };

  return { tag: "p", offset: 0 };
}

function renderRun(text: string, at: number, clock: InkClock, key: string): ReactNode {
  const nodes: ReactNode[] = [];
  let plain = "";
  let ink = "";
  let inkDelay = 0;
  let inkKey = 0;

  const flushPlain = () => {
    if (!plain) return;
    nodes.push(plain);
    plain = "";
  };
  const flushInk = () => {
    if (!ink) return;
    nodes.push(
      <span
        key={`${key}:${inkKey}`}
        className="md-ink"
        style={{ animationDelay: `${Math.round(inkDelay)}ms` }}
      >
        {ink}
      </span>,
    );
    ink = "";
    inkKey++;
  };

  for (const { segment, index } of graphemes.segment(text)) {
    const delay = clock.delays[at + index];
    
    if (isInkSettled(delay, clock.bloomMs)) {
      flushInk();
      plain += segment;
      continue;
    }
    
    if (ink && Math.round(delay) !== Math.round(inkDelay)) {
      flushInk();
    }
    flushPlain();
    inkDelay = delay;
    ink += segment;
  }
  flushInk();
  flushPlain();
  return <Fragment key={key}>{nodes}</Fragment>;
}





function renderInline(text: string, at: number, clock: InkClock): ReactNode[] {
  const nodes: ReactNode[] = [];
  let index = 0;
  let buffer = "";
  let bufferAt = 0;
  let seq = 0;

  const flush = () => {
    if (!buffer) return;
    nodes.push(renderRun(buffer, bufferAt, clock, `t${seq++}`));
    buffer = "";
  };

  while (index < text.length) {
    const char = text[index];
    if (char === "`") {
      const close = text.indexOf("`", index + 1);
      const end = close > index ? close : text.length;
      flush();
      nodes.push(
        <code key={`c${seq++}`}>
          {renderRun(text.slice(index + 1, end), at + index + 1, clock, `c${seq}`)}
        </code>,
      );
      if (close < 0) return nodes;
      index = close + 1;
      continue;
    }
    if (char === "*" && text[index + 1] === "*") {
      const close = text.indexOf("**", index + 2);
      const end = close > index ? close : text.length;
      flush();
      nodes.push(
        <strong key={`s${seq++}`}>
          {renderRun(text.slice(index + 2, end), at + index + 2, clock, `s${seq}`)}
        </strong>,
      );
      if (close < 0) return nodes;
      index = close + 2;
      continue;
    }
    if (!buffer) bufferAt = at + index;
    buffer += char;
    index++;
  }
  flush();
  return nodes;
}

export const InkTail = memo(function InkTail({
  text,
  animate = true,
}: {
  text: string;
  

  animate?: boolean;
}) {
  const clockRef = useRef<InkClock>(createInkClock());
  const clock = useMemo(() => {
    const next = advanceInkClock(clockRef.current, text, performance.now());
    clockRef.current = next;
    return next;
  }, [text]);

  const line = readTailLine(text);
  if (line.empty) return null;

  
  const style = {
    "--md-ink-ms": `${Math.round(clock.bloomMs)}ms`,
  } as CSSProperties;
  const still = animate ? "" : " markdown-stream-tail--still";
  const className = line.marker
    ? `markdown-stream-tail markdown-stream-tail--item${still}`
    : `markdown-stream-tail${still}`;
  const content = renderInline(text.slice(line.offset), line.offset, clock);

  if (line.tag === "blockquote") {
    return (
      <blockquote className={className} style={style}>
        {content}
      </blockquote>
    );
  }
  if (line.tag === "p") {
    return (
      <p className={className} style={style} data-marker={line.marker}>
        {content}
      </p>
    );
  }
  switch (line.tag) {
    case "h1":
      return <h1 className={className} style={style}>{content}</h1>;
    case "h2":
      return <h2 className={className} style={style}>{content}</h2>;
    case "h3":
      return <h3 className={className} style={style}>{content}</h3>;
    case "h4":
      return <h4 className={className} style={style}>{content}</h4>;
    case "h5":
      return <h5 className={className} style={style}>{content}</h5>;
    default:
      return <h6 className={className} style={style}>{content}</h6>;
  }
});
