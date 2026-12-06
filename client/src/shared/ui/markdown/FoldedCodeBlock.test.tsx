import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MarkdownRenderer } from "./MarkdownRenderer";

const listing = (count: number) =>
  ["```ts", ...Array.from({ length: count }, (_, index) => `const v${index} = ${index};`), "```"].join("\n");

const foldToggle = () => screen.getByRole("button", { name: /展开全文|Show all/ });

describe("long code listings", () => {
  it("keeps a long listing as plain folded text instead of highlighting it", () => {
    const { container } = render(<MarkdownRenderer content={listing(260)} />);

    
    expect(container.querySelector(".md-shiki-block")).toBeNull();
    expect(container.textContent).toContain("const v0 = 0;");
    expect(container.textContent).not.toContain("const v259 = 259;");

    fireEvent.click(foldToggle());

    expect(screen.getByText(/const v259 = 259;/)).toBeInTheDocument();
  });

  it("leaves a short listing to the highlighter, with nothing to unfold", () => {
    const { container } = render(<MarkdownRenderer content={listing(4)} />);

    expect(screen.queryByRole("button", { name: /展开全文|Show all/ })).toBeNull();
    expect(container.textContent).toContain("const v3 = 3;");
  });
});
