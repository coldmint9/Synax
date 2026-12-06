import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StreamingTextBlock } from "../StreamingTextBlock";
import { frameTickerResetForTests } from "../../../shared/core/frameTicker";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "requestAnimationFrame", "cancelAnimationFrame"] });
});
afterEach(() => { cleanup(); frameTickerResetForTests(); vi.useRealTimers(); });
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

function root(container: HTMLElement): HTMLElement {
  return container.querySelector(".agent-conversation-copy") as HTMLElement;
}

it("lands a completed line as its own element and keeps the open line live", () => {
  const view = render(<StreamingTextBlock text="" isStreaming />);
  view.rerender(<StreamingTextBlock text={"第一行\n第二"} isStreaming />);
  advance(16);

  const landed = root(view.container).querySelectorAll(".session-line[data-line-landed]");
  expect(landed).toHaveLength(1);
  expect(landed[0]).toHaveTextContent("第一行");
  
  expect(root(view.container).querySelector(".session-line--live")).toHaveTextContent("第二");
  expect(view.container.querySelectorAll(".session-text-paragraph")).toHaveLength(1);
});

it("never rewrites a landed line, so its landing motion plays once", () => {
  const view = render(<StreamingTextBlock text="" isStreaming />);
  view.rerender(<StreamingTextBlock text={"第一行\n第二行"} isStreaming />);
  advance(16);
  const first = root(view.container).querySelector(".session-line[data-line-landed]")!;
  const firstText = first.firstChild!;
  view.rerender(<StreamingTextBlock text={"第一行\n第二行\n第三"} isStreaming />);
  advance(200);
  const lines = root(view.container).querySelectorAll(".session-line[data-line-landed]");
  expect(lines).toHaveLength(2);
  expect(lines[0]).toBe(first);
  expect(first.firstChild).toBe(firstText);
});

it("keeps the reply's newlines in the text so it wraps and copies as one stream", () => {
  const view = render(<StreamingTextBlock text={"第一行\n第二行\n\n第四行"} isStreaming={false} />);
  const paragraphs = [...view.container.querySelectorAll(".session-text-paragraph")];
  expect(paragraphs.map((paragraph) => paragraph.textContent)).toEqual([
    "第一行\n第二行",
    "第四行",
  ]);
  expect(root(view.container).querySelectorAll(".session-line[data-line-landed]")).toHaveLength(3);
  
  expect(view.container.querySelector(".session-line--live")).toBeNull();
  expect(view.container.querySelector(".session-stream-cursor")).toBeNull();
});

it("shows the caret while streaming and drops it when the reply completes", () => {
  const view = render(<StreamingTextBlock text={"第一行\n第二"} isStreaming />);
  advance(16);
  expect(view.container.querySelector(".session-stream-cursor")).not.toBeNull();
  view.rerender(<StreamingTextBlock text={"第一行\n第二"} isStreaming={false} />);
  expect(view.container.querySelector(".session-stream-cursor")).toBeNull();
  expect(root(view.container).textContent).toBe("第一行\n第二");
});
