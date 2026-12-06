import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BufferedMarkdown } from "../BufferedMarkdown";

afterEach(() => vi.useRealTimers());






function contentNodes(root: Element | null): string[] {
  if (!root) return [];
  const nodes: string[] = [];
  const visit = (parent: Element) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        
        const text = node.textContent ?? "";
        if (text.trim()) nodes.push(`#text:${text}`);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const child = node as Element;
      if (
        child.classList.contains("session-markdown-stream") ||
        child.classList.contains("session-markdown-block") ||
        child.classList.contains("agent-conversation-copy")
      ) {
        visit(child);
      } else {
        nodes.push(child.outerHTML);
      }
    }
  };
  visit(root);
  return nodes;
}






function renderedNodes(content: string): { single: string[]; streamed: string[] } {
  const single = render(<BufferedMarkdown content={content} isStreaming={false} />);
  const singleNodes = contentNodes(single.container.querySelector(".feed-prose"));
  single.unmount();

  const streamed = render(<BufferedMarkdown content={`${content}\n`} isStreaming />);
  const streamNodes = contentNodes(
    streamed.container.querySelector(".session-markdown-stream"),
  );
  streamed.unmount();
  return { single: singleNodes, streamed: streamNodes };
}

describe("BufferedMarkdown", () => {
  it("reveals complete lines as Markdown and the partial line as plain text", () => {
    vi.useFakeTimers();
    const { container } = render(
      <BufferedMarkdown content={"# Answer\nSecond line"} isStreaming />,
    );

    expect(container.querySelector("h1")).toHaveTextContent("Answer");
    act(() => vi.advanceTimersByTime(200));
    expect(container.querySelector("h1")).toHaveTextContent("Answer");
    
    const tail = container.querySelector(".markdown-stream-tail");
    expect(tail).toHaveTextContent("Second line");
    expect(tail?.tagName).toBe("P");
    expect(
      container.querySelector(
        ".agent-conversation-copy.feed-prose > .markdown-stream-tail",
      ),
    ).not.toBeNull();
  });

  it("keeps the open line's marker markup while its bloom is switched off", () => {
    vi.useFakeTimers();
    const { container } = render(
      <BufferedMarkdown content={"# Answer\n正在**输出"} isStreaming />,
    );
    act(() => vi.advanceTimersByTime(200));
    const tail = container.querySelector(".markdown-stream-tail") as HTMLElement | null;
    expect(tail).not.toBeNull();
    
    
    expect(tail).toHaveClass("markdown-stream-tail--still");
    expect(tail!.style.getPropertyValue("--md-ink-ms")).toMatch(/ms$/);
    expect(tail!.querySelector("strong")).toHaveTextContent("输出");
    expect(tail).not.toHaveTextContent("**");
  });

  it("streams a long single paragraph instead of freezing until its newline", () => {
    vi.useFakeTimers();
    const paragraph =
      "这是一个很长的段落，模拟模型连续输出且长时间不换行的场景，旧实现会一直不渲染直到段落结束。";
    const { container, rerender } = render(
      <BufferedMarkdown content={paragraph.slice(0, 12)} isStreaming />,
    );
    act(() => vi.advanceTimersByTime(40));
    const initial = container.textContent ?? "";
    expect(initial).toContain(paragraph.slice(0, 12));
    act(() => vi.advanceTimersByTime(160));
    expect(container.querySelector(".markdown-stream-tail")).toHaveTextContent(
      paragraph.slice(0, 12),
    );

    
    rerender(<BufferedMarkdown content={paragraph.slice(0, 60)} isStreaming />);
    act(() => vi.advanceTimersByTime(200));
    expect(container.querySelector(".markdown-stream-tail")).toHaveTextContent(
      paragraph.slice(0, 60),
    );

    rerender(<BufferedMarkdown content={paragraph} isStreaming />);
    act(() => vi.advanceTimersByTime(200));
    expect(container).toHaveTextContent(paragraph);

    
    rerender(<BufferedMarkdown content={paragraph} isStreaming={false} />);
    expect(
      container.querySelector(".markdown-stream-tail"),
    ).not.toBeInTheDocument();
  });

  it("lands a multi-line packet line by line and stops its frame when caught up", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <BufferedMarkdown content="one" isStreaming />,
    );
    
    expect(vi.getTimerCount()).toBe(0);
    expect(container.textContent).toContain("one");

    rerender(<BufferedMarkdown content={"one\ntwo\nthree"} isStreaming />);
    
    expect(vi.getTimerCount()).toBe(1);
    act(() => vi.advanceTimersByTime(16));
    const stable = () => container.querySelector(".agent-conversation-copy.feed-prose");
    expect(stable()).toHaveTextContent("one");
    expect(stable()).not.toHaveTextContent("two");
    
    expect(container.querySelector(".markdown-stream-tail")).toHaveTextContent("three");

    act(() => vi.advanceTimersByTime(200));
    expect(stable()).toHaveTextContent("two");
    expect(container.querySelector(".markdown-stream-tail")).toHaveTextContent("three");

    rerender(<BufferedMarkdown content={"one\ntwo\nthree\n"} isStreaming />);
    act(() => vi.advanceTimersByTime(200));
    expect(container.querySelector(".markdown-stream-tail")).toBeNull();
    expect(stable()).toHaveTextContent("one two three");
    expect(vi.getTimerCount()).toBe(0);

    
    rerender(<BufferedMarkdown content={"one\ntwo\nthree\n"} isStreaming={false} />);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for the work-log collapse before showing the final answer", () => {
    vi.useFakeTimers();
    const { container } = render(
      <BufferedMarkdown
        content="Final answer"
        isStreaming={false}
        startDelayMs={420}
      />,
    );
    expect(container).not.toHaveTextContent("Final answer");
    act(() => vi.advanceTimersByTime(419));
    expect(container).not.toHaveTextContent("Final answer");
    act(() => vi.advanceTimersByTime(1));
    expect(container).toHaveTextContent("Final answer");
  });

  it("parses completed blocks once and re-renders only the open block", () => {
    const view = render(
      <BufferedMarkdown content={"# A\n\nfirst paragraph\n\nsecond"} isStreaming />,
    );
    const completed = () => view.container.querySelectorAll(".session-markdown-block");
    expect(completed()).toHaveLength(2);
    expect(completed()[0]).toHaveClass("session-markdown-block");
    expect(completed()[0].querySelector("h1")).toHaveTextContent("A");
    expect(completed()[1]).toHaveTextContent("first paragraph");
    expect(completed()[0]).not.toHaveTextContent("second");
    
    expect(view.container.querySelector(".markdown-stream-tail")).toHaveTextContent("second");
    expect(
      view.container.querySelector(
        ".agent-conversation-copy.feed-prose > .markdown-stream-tail",
      ),
    ).not.toBeNull();

    const first = completed()[0];
    const second = completed()[1];
    view.rerender(
      <BufferedMarkdown content={"# A\n\nfirst paragraph\n\nsecond grows"} isStreaming />,
    );
    expect(completed()[0]).toBe(first);
    expect(completed()[1]).toBe(second);
    expect(completed()).toHaveLength(2);
    expect(view.container.querySelector(".markdown-stream-tail")).toHaveTextContent(
      "second grows",
    );
  });

  it("keeps a never-streamed answer in one Markdown root", () => {
    const view = render(
      <BufferedMarkdown content={"one\n\ntwo\n\nthree"} isStreaming={false} />,
    );
    expect(view.container.querySelectorAll(".session-markdown-block")).toHaveLength(0);
    expect(view.container.querySelector(".session-markdown-stream")).toBeNull();
    expect(view.container.querySelector(".session-markdown-open")).toBeNull();
    expect(
      view.container.querySelectorAll(".agent-conversation-copy.feed-prose"),
    ).toHaveLength(1);
    expect(view.container).toHaveTextContent("one two three");
  });

  it("keeps the streamed block structure when the stream finishes", () => {
    const content = "# A\n\nfirst paragraph\n\nsecond";
    const view = render(<BufferedMarkdown content={content} isStreaming />);
    const completed = () => view.container.querySelectorAll(".session-markdown-block");
    expect(completed()).toHaveLength(2);
    const first = completed()[0];
    const second = completed()[1];
    const text = view.container.textContent;

    view.rerender(<BufferedMarkdown content={content} isStreaming={false} />);

    
    
    expect(view.container.querySelector(".session-markdown-stream")).not.toBeNull();
    expect(completed()).toHaveLength(2);
    expect(completed()[0]).toBe(first);
    expect(completed()[1]).toBe(second);
    expect(view.container.querySelector(".markdown-stream-tail")).toBeNull();
    expect(view.container.textContent).toBe(text);
  });

  it("freezes a safe paragraph block and keeps its DOM as later lines arrive", () => {
    vi.useFakeTimers();
    const view = render(
      <BufferedMarkdown content={"first paragraph\n\nsecond"} isStreaming />,
    );
    const completed = () => view.container.querySelectorAll(".session-markdown-block");
    expect(completed()).toHaveLength(1);
    expect(completed()[0]).toHaveTextContent("first paragraph");
    const block = completed()[0];

    view.rerender(
      <BufferedMarkdown
        content={"first paragraph\n\nsecond grows\n\nthird"}
        isStreaming
      />,
    );
    act(() => vi.advanceTimersByTime(200));
    expect(completed()).toHaveLength(2);
    expect(completed()[0]).toBe(block);
    expect(completed()[1]).toHaveTextContent("second grows");
  });

  it("keeps completed blocks parsed while an unclosed fence stays plain", () => {
    const view = render(
      <BufferedMarkdown
        content={"Intro\n\nBefore\n```ts\nconst x = 1"}
        isStreaming
      />,
    );
    const completed = view.container.querySelectorAll(".session-markdown-block");
    expect(completed).toHaveLength(1);
    expect(completed[0]).toHaveTextContent("Intro");
    expect(completed[0].querySelector(".markdown-stream-pending")).toBeNull();
    const pending = view.container.querySelector(".markdown-stream-pending");
    expect(pending).toBeInTheDocument();
    expect(pending).toHaveTextContent("const x = 1");
    expect(pending).not.toHaveTextContent("Intro");
  });

  it("keeps an unfinished code fence plain until the closing fence arrives", async () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <BufferedMarkdown content={"Before\n```ts\nconst x = 1"} isStreaming />,
    );
    act(() => vi.advanceTimersByTime(200));
    expect(
      container.querySelector(".markdown-stream-pending"),
    ).toBeInTheDocument();
    expect(container.querySelector(".markdown-code-block__header")).toHaveTextContent("ts");
    expect(container.querySelector(".markdown-stream-pending code")).toHaveTextContent("const x = 1");
    expect(container.querySelector(".markdown-stream-pending code")).not.toHaveTextContent("```");
    expect(
      container.querySelector(".md-shiki-block"),
    ).not.toBeInTheDocument();

    rerender(
      <BufferedMarkdown
        content={"Before\n```ts\nconst x = 1\n```\n"}
        isStreaming
      />,
    );
    
    act(() => vi.advanceTimersByTime(600));
    vi.useRealTimers();
    await waitFor(
      () =>
        expect(
          container.querySelector(".md-shiki-block"),
        ).toBeInTheDocument(),
      { timeout: 5000 },
    );
  });

  it("wraps the frozen blocks and the open root, marking only the open root", () => {
    const { container } = render(
      <BufferedMarkdown content={"# A\n\ntext\n\nopen"} isStreaming />,
    );
    const wrapper = container.querySelector(".session-markdown-stream");
    expect(wrapper).not.toBeNull();
    const children = Array.from(wrapper!.children);
    expect(children).toHaveLength(3);
    expect(children[0]).toHaveClass("session-markdown-block");
    expect(children[1]).toHaveClass("session-markdown-block");
    expect(
      children[0].querySelector(".agent-conversation-copy.feed-prose"),
    ).not.toHaveClass("session-markdown-open");
    expect(
      children[1].querySelector(".agent-conversation-copy.feed-prose"),
    ).not.toHaveClass("session-markdown-open");
    expect(children[2]).toHaveClass(
      "agent-conversation-copy",
      "feed-prose",
      "session-markdown-open",
    );
    expect(children[2]).toHaveTextContent("open");
  });

  describe("streamed structure matches the single root", () => {
    const cases: Array<[string, string]> = [
      [
        "a loose list with an indented item paragraph",
        "- Step one\n\n Detail about step one.\n\n- Step two",
      ],
      [
        "a loose list with a two-space item paragraph",
        "- Step one\n\n  Detail about step one.\n\n- Step two",
      ],
      ["an ordered list continuing at 2", "1. one\n\n2. two"],
      [
        "a reference definition and its reference",
        "[docs]: https://example.com\n\nSee [the docs][docs].",
      ],
      ["an indented code block", "    const a = 1\n\n    const b = 2"],
      ["a one-space indented run", " const a = 1\n\n const b = 2"],
      ["display math", "$$\na\n\nb\n$$"],
      ["an HTML block", "<div>\na\n\nb\n</div>"],
      ["a blockquote across a blank quoted line", "> quote\n\n> more"],
      ["a heading and a loose list", "# Title\n- one\n\n- two"],
      ["a heading and an ordered list", "## Steps\n1. First\n\n2. Second"],
      ["a heading and an HTML block", "# H\n<pre>\n\nx\n</pre>"],
      ["a heading and a blockquote", "# H\n> quoted\n\nafter"],
      ["a heading and indented code", "# H\n    const a = 1\n\nafter"],
      ["a heading and display math", "# H\n$$\nx\n\n$$\n\nafter"],
      [
        "paragraphs, a tight list and a fence across frozen blocks",
        "# A\n\ntext\n\n- one\n- two\n\n```\nconst a = 1\n```\n\ntail",
      ],
    ];

    it.each(cases)("keeps the structure for %s", (_name, content) => {
      const { single, streamed } = renderedNodes(content);
      expect(streamed).toEqual(single);
      expect(streamed.length).toBeGreaterThan(0);
    });

    it("keeps a loose list as one list with the detail inside its first item", () => {
      const { container } = render(
        <BufferedMarkdown
          content={"- Step one\n\n  Detail about step one.\n\n- Step two\n"}
          isStreaming
        />,
      );
      const wrapper = container.querySelector(".session-markdown-stream");
      expect(wrapper!.querySelectorAll(".session-markdown-block")).toHaveLength(0);
      const lists = wrapper!.querySelectorAll("ul");
      expect(lists).toHaveLength(1);
      const items = Array.from(lists[0].children).filter(
        (child) => child.tagName === "LI",
      );
      expect(items).toHaveLength(2);
      expect(items[0]).toHaveTextContent("Detail about step one.");
      expect(items[1]).toHaveTextContent("Step two");
    });

    it("keeps an ordered list continuing at 2", () => {
      const { container } = render(
        <BufferedMarkdown content={"1. one\n\n2. two\n"} isStreaming />,
      );
      const lists = container.querySelectorAll(".session-markdown-stream ol");
      expect(lists).toHaveLength(1);
      expect(Array.from(lists[0].children)).toHaveLength(2);
    });

    it("keeps an indented code block together", () => {
      const { container } = render(
        <BufferedMarkdown
          content={"    const a = 1\n\n    const b = 2\n"}
          isStreaming
        />,
      );
      expect(container.querySelectorAll(".session-markdown-block")).toHaveLength(0);
      const pres = container.querySelectorAll(".session-markdown-stream pre");
      expect(pres).toHaveLength(1);
      expect(pres[0]).toHaveTextContent("const a = 1");
      expect(pres[0]).toHaveTextContent("const b = 2");
    });

    it("keeps display math in one block", () => {
      const { container } = render(
        <BufferedMarkdown content={"$$\na\n\nb\n$$\n"} isStreaming />,
      );
      expect(container.querySelectorAll(".session-markdown-block")).toHaveLength(0);
      expect(container.querySelectorAll(".katex-display")).toHaveLength(1);
    });

    it("keeps an HTML block in one block", () => {
      const { container } = render(
        <BufferedMarkdown content={"<div>\na\n\nb\n</div>\n"} isStreaming />,
      );
      expect(container.querySelectorAll(".session-markdown-block")).toHaveLength(0);
      const wrapper = container.querySelector(".session-markdown-stream");
      expect(wrapper!.textContent).toContain("<div>");
      expect(wrapper!.textContent).toContain("</div>");
      expect(wrapper!.textContent).toContain("b");
    });

    it("keeps a blockquote across a blank quoted line in one block", () => {
      const { container } = render(
        <BufferedMarkdown content={"> quote\n\n> more\n"} isStreaming />,
      );
      expect(container.querySelectorAll(".session-markdown-block")).toHaveLength(0);
    });

    it("keeps a document with a reference definition in one block", () => {
      const { container } = render(
        <BufferedMarkdown
          content={"[docs]: https://example.com\n\nSee [the docs][docs].\n"}
          isStreaming
        />,
      );
      expect(container.querySelectorAll(".session-markdown-block")).toHaveLength(0);
      expect(
        container.querySelector(".session-markdown-stream a"),
      ).toHaveAttribute("href", "https://example.com");
    });
  });
});
