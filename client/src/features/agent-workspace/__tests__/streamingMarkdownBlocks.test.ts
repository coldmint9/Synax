import { describe, expect, it } from "vitest";
import { splitMarkdownBlocks } from "../streamingMarkdownBlocks";


function merge(split: ReturnType<typeof splitMarkdownBlocks>): string {
  return [...split.blocks, split.open].filter(Boolean).join("\n\n");
}


function contentLines(text: string): string[] {
  return text.split("\n").filter((line) => !/^[ \t\r]*$/.test(line));
}

describe("splitMarkdownBlocks", () => {
  it("returns nothing for empty input", () => {
    expect(splitMarkdownBlocks("")).toEqual({ blocks: [], open: "" });
    expect(splitMarkdownBlocks("\n\n")).toEqual({ blocks: [], open: "" });
  });

  it("keeps an answer without blank lines as one open block", () => {
    expect(splitMarkdownBlocks("one line")).toEqual({ blocks: [], open: "one line" });
    expect(splitMarkdownBlocks("one\ntwo")).toEqual({ blocks: [], open: "one\ntwo" });
  });

  it("splits paragraphs on blank lines and keeps the trailing one open", () => {
    expect(splitMarkdownBlocks("one\n\ntwo\n\nthree")).toEqual({
      blocks: ["one", "two"],
      open: "three",
    });
  });

  it("collapses multiple blank lines into one separator", () => {
    expect(splitMarkdownBlocks("one\n\n\n\ntwo")).toEqual({
      blocks: ["one"],
      open: "two",
    });
  });

  it("keeps blank lines inside a closed backtick fence", () => {
    expect(
      splitMarkdownBlocks("```ts\nconst a = 1\n\nconst b = 2\n```\n\nafter"),
    ).toEqual({
      blocks: ["```ts\nconst a = 1\n\nconst b = 2\n```"],
      open: "after",
    });
  });

  it("tracks tilde fences like backtick fences", () => {
    expect(splitMarkdownBlocks("~~~\na\n\nb\n~~~\n\nafter")).toEqual({
      blocks: ["~~~\na\n\nb\n~~~"],
      open: "after",
    });
  });

  it("does not let a shorter fence close a longer one", () => {
    expect(splitMarkdownBlocks("````\n```\n````\n\nafter")).toEqual({
      blocks: ["````\n```\n````"],
      open: "after",
    });
  });

  it("does not let one fence marker close the other kind", () => {
    expect(splitMarkdownBlocks("```\n~~~\n\n~~~\n```\n\nafter")).toEqual({
      blocks: ["```\n~~~\n\n~~~\n```"],
      open: "after",
    });
  });

  it("keeps a heading and its tight list together", () => {
    const content = "# Title\n- one\n- two\n\nnext";
    expect(splitMarkdownBlocks(content)).toEqual({ blocks: [], open: content });
  });

  it("leaves an unclosed fence in the open block across blank lines", () => {
    expect(splitMarkdownBlocks("intro\n\n```ts\nconst a = 1\n\nconst b = 2")).toEqual({
      blocks: ["intro"],
      open: "```ts\nconst a = 1\n\nconst b = 2",
    });
  });

  it("completes the block above a fence opener", () => {
    expect(splitMarkdownBlocks("intro\n\n```ts\ncode\n```")).toEqual({
      blocks: ["intro"],
      open: "```ts\ncode\n```",
    });
  });

  it("completes a block whose separator reaches the end of the answer", () => {
    expect(splitMarkdownBlocks("done\n\n")).toEqual({ blocks: ["done"], open: "" });
    expect(splitMarkdownBlocks("done\n\ndone too\n\n\n")).toEqual({
      blocks: ["done", "done too"],
      open: "",
    });
  });

  it("keeps a trailing newline inside the open block", () => {
    expect(splitMarkdownBlocks("line\n")).toEqual({ blocks: [], open: "line\n" });
  });

  describe("conservative freezing", () => {
    it("keeps a loose list with an indented item paragraph in one block", () => {
      
      
      
      for (const content of [
        "- Step one\n\n Detail about step one.\n\n- Step two",
        "- Step one\n\n  Detail about step one.\n\n- Step two",
      ]) {
        expect(splitMarkdownBlocks(content)).toEqual({ blocks: [], open: content });
      }
    });

    it("keeps ordered list items together", () => {
      for (const content of ["1. one\n\n2. two", "1) one\n\n2) two"]) {
        expect(splitMarkdownBlocks(content)).toEqual({ blocks: [], open: content });
      }
    });

    it("keeps a heading with a following loose or ordered list in one block", () => {
      
      
      for (const content of [
        "# Title\n- one\n\n- two",
        "## Steps\n1. First\n\n2. Second",
      ]) {
        expect(splitMarkdownBlocks(content)).toEqual({ blocks: [], open: content });
      }
    });

    it("keeps a heading with a following HTML, quote, code or math block in one block", () => {
      for (const content of [
        "# H\n<pre>\n\nx\n</pre>",
        "# H\n> quoted\n\nafter",
        "# H\n    const a = 1\n\nafter",
        "# H\n$$\nx\n\n$$\n\nafter",
      ]) {
        expect(splitMarkdownBlocks(content)).toEqual({ blocks: [], open: content });
      }
    });

    it("keeps a list and everything after it in the open block", () => {
      
      
      expect(splitMarkdownBlocks("- one\n- two\n\ntail")).toEqual({
        blocks: [],
        open: "- one\n- two\n\ntail",
      });
      expect(splitMarkdownBlocks("- one\n\n# Heading\n\nbody")).toEqual({
        blocks: [],
        open: "- one\n\n# Heading\n\nbody",
      });
    });

    it("keeps a blockquote whole while quoted lines continue", () => {
      const content = "> quote\n\n> more";
      expect(splitMarkdownBlocks(content)).toEqual({ blocks: [], open: content });
      const followed = "> quote\n\ntail";
      expect(splitMarkdownBlocks(followed)).toEqual({ blocks: [], open: followed });
    });

    it("keeps indented code lines together", () => {
      const code = "    const a = 1\n\n    const b = 2";
      expect(splitMarkdownBlocks(code)).toEqual({ blocks: [], open: code });
      const followed = "    const a = 1\n\nplain";
      expect(splitMarkdownBlocks(followed)).toEqual({ blocks: [], open: followed });
    });

    it("freezes a shallow indent, which a blank line still terminates", () => {
      
      const shallow = " const a = 1\n\n const b = 2";
      expect(splitMarkdownBlocks(shallow)).toEqual({
        blocks: [" const a = 1"],
        open: " const b = 2",
      });
    });

    it("keeps display math until its closing $$", () => {
      const math = "$$\na\n\nb\n$$";
      expect(splitMarkdownBlocks(math)).toEqual({ blocks: [], open: math });
      const followed = `${math}\n\nafter`;
      expect(splitMarkdownBlocks(followed)).toEqual({ blocks: [], open: followed });
      
      
      const closed = "$$a$$\n\nafter";
      expect(splitMarkdownBlocks(closed)).toEqual({ blocks: [], open: closed });
    });

    it("keeps an HTML block open until its tags close", () => {
      const html = "<div>\na\n\nb\n</div>";
      expect(splitMarkdownBlocks(html)).toEqual({ blocks: [], open: html });
      const followed = `${html}\n\nafter`;
      expect(splitMarkdownBlocks(followed)).toEqual({ blocks: [], open: followed });
      const closed = "<div>done</div>\n\nnext";
      expect(splitMarkdownBlocks(closed)).toEqual({ blocks: [], open: closed });
    });

    it("keeps an HTML comment across blank lines", () => {
      const comment = "<!-- open\n\nstill open -->";
      expect(splitMarkdownBlocks(comment)).toEqual({ blocks: [], open: comment });
      const followed = `${comment}\n\nafter`;
      expect(splitMarkdownBlocks(followed)).toEqual({ blocks: [], open: followed });
    });

    it("does not split when a reference definition exists anywhere", () => {
      const content = "[docs]: https://example.com\n\nSee [the docs][docs].";
      expect(splitMarkdownBlocks(content)).toEqual({ blocks: [], open: content });
      const footnote = "Text\n\n[^1]: note\n\nMore[^1]";
      expect(splitMarkdownBlocks(footnote)).toEqual({ blocks: [], open: footnote });
    });

    it("detects indented and container-scoped reference definitions", () => {
      const indented = "See [docs]\n\n   [docs]: https://example.com";
      expect(splitMarkdownBlocks(indented)).toEqual({ blocks: [], open: indented });
      const quoted = "See [a]\n\n> [a]: https://example.com";
      expect(splitMarkdownBlocks(quoted)).toEqual({ blocks: [], open: quoted });
      const listed = "See [a]\n\n- [a]: https://example.com";
      expect(splitMarkdownBlocks(listed)).toEqual({ blocks: [], open: listed });
      const footnote = "Text[^1]\n\n   [^1]: note";
      expect(splitMarkdownBlocks(footnote)).toEqual({ blocks: [], open: footnote });
    });

    it("ignores definition-looking lines inside a closed fence", () => {
      const content = "Intro\n\n```\n[docs]: https://example.com\n```\n\nafter";
      expect(splitMarkdownBlocks(content)).toEqual({
        blocks: ["Intro", "```\n[docs]: https://example.com\n```"],
        open: "after",
      });
    });

    it("still freezes paragraphs, headings, tables and closed fences", () => {
      expect(
        splitMarkdownBlocks("# A\n\n| a | b |\n| - | - |\n\n```\nx\n```\n\ntail"),
      ).toEqual({
        blocks: ["# A", "| a | b |\n| - | - |", "```\nx\n```"],
        open: "tail",
      });
    });

    it("ignores unsafe-looking lines inside a closed fence", () => {
      const block = "```html\n- not a list\n<div>\n\n</div>\n```";
      expect(splitMarkdownBlocks(`${block}\n\nafter`)).toEqual({
        blocks: [block],
        open: "after",
      });
    });
  });

  it("preserves every non-blank line exactly once, in order", () => {
    const samples = [
      "# A\n\nparagraph\n\n- one\n- two\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\ntail",
      "~~~\na\n\n~~~\nplain\n\n> quote",
      "```\nunclosed\n\nstill code",
      "- Step one\n\n  Detail about step one.\n\n- Step two\n\nAfter",
      "    const a = 1\n\n    const b = 2\n\nafter",
      "$$\na\n\nb\n$$\n\nafter",
      "<div>\na\n\nb\n</div>\n\nafter",
      "one\n\n\n\ntwo",
      "one\n\ntwo\n",
      "",
    ];
    for (const sample of samples) {
      const split = splitMarkdownBlocks(sample);
      expect(contentLines(merge(split))).toEqual(contentLines(sample));
      for (const block of split.blocks) {
        expect(block).not.toBe("");
        expect(block.startsWith("\n")).toBe(false);
        expect(block.endsWith("\n")).toBe(false);
      }
    }
  });

  it("never rewrites a completed block; a conservative freeze may only reopen the last one", () => {
    const content =
      "Intro\n\n- one\n\n  detail\n\n- two\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\ntail";
    let previous: ReturnType<typeof splitMarkdownBlocks> = { blocks: [], open: "" };
    for (let end = 1; end <= content.length; end += 1) {
      const split = splitMarkdownBlocks(content.slice(0, end));
      
      
      const stable = Math.max(0, previous.blocks.length - 1);
      expect(split.blocks.slice(0, stable)).toEqual(previous.blocks.slice(0, stable));
      expect(split.blocks.length).toBeGreaterThanOrEqual(previous.blocks.length - 1);
      previous = split;
    }
    
    
    expect(previous.blocks).toEqual(["Intro"]);
    expect(previous.open).toBe(
      "- one\n\n  detail\n\n- two\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\ntail",
    );
  });
});
