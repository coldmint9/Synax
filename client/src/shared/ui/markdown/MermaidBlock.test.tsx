import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MermaidBlock } from "./MermaidBlock";

const CODE = "graph TD\n  A-->B";

describe("MermaidBlock", () => {
  it("zooms the rendered diagram in place", () => {
    render(<MermaidBlock code={CODE} />);

    expect(screen.getByRole("button", { name: "100%" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "适应宽度" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(screen.getByRole("button", { name: "150%" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "适应宽度" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "缩小" }));
    expect(screen.getByRole("button", { name: "100%" })).toBeInTheDocument();
  });

  it("leaves a plain wheel to the transcript scroll", () => {
    render(<MermaidBlock code={CODE} />);
    const stage = screen.getByRole("group", { name: "图表" });

    fireEvent.wheel(stage, { deltaY: -100 });
    expect(screen.getByRole("button", { name: "100%" })).toBeInTheDocument();
  });

  it("opens the zoomable full-screen preview", () => {
    render(<MermaidBlock code={CODE} />);

    fireEvent.click(screen.getByRole("button", { name: "全屏预览图表" }));

    expect(screen.getByRole("dialog", { name: "图表" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "适应窗口" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭图表预览" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("falls back to the source for unsupported diagrams", () => {
    render(<MermaidBlock code={"pie title Pets\n  \"Dogs\": 3"} />);

    expect(screen.getByText(/pie title Pets/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "放大" })).not.toBeInTheDocument();
  });
});
