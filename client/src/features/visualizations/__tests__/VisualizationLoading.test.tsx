import postcss from "postcss";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import css from "../visualizations.css?raw";
import { VisualizationLoading } from "../VisualizationLoading";

const stylesheet = postcss.parse(css);

function declarations(selector: string, media?: string): Record<string, string> {
  const found: Record<string, string> = {};
  stylesheet.walkRules((rule) => {
    const parent = rule.parent;
    const insideMedia =
      parent?.type === "atrule" && parent.name === "media" ? parent.params : undefined;
    if (insideMedia !== media) return;
    const selectors = rule.selectors.map((part) => part.replace(/\s+/g, " ").trim());
    if (!selectors.includes(selector)) return;
    rule.walkDecls((declaration) => {
      found[declaration.prop] = declaration.value;
    });
  });
  return found;
}

describe("visualization loading layer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders one glass placeholder and no ASCII artwork", () => {
    const { container } = render(<VisualizationLoading compact />);
    const status = screen.getByRole("status", { name: "正在生成交互预览" });

    expect(status).toHaveClass("visualization-loading", "visualization-loading--compact");
    
    expect(container.querySelector("pre")).toBeNull();
    expect(container.textContent).toBe("正在生成交互预览");
    expect(status.querySelector(".visualization-loading__ghost-plate")).not.toBeNull();
  });

  it("takes the waiting surface's own status copy", () => {
    render(<VisualizationLoading label="正在加载合并任务…" />);

    expect(
      screen.getByRole("status", { name: "正在加载合并任务…" }),
    ).toHaveClass("visualization-loading");
  });

  it("frosts the frame behind real gaussian blur", () => {
    const pane = declarations(".visualization-loading");

    expect(pane["backdrop-filter"]).toContain("blur(18px)");
    expect(pane["-webkit-backdrop-filter"]).toContain("blur(18px)");
    expect(pane["background"]).toContain("--card");
  });

  it("clarifies its content only after the 200ms delay", () => {
    const focus = declarations(".visualization-loading__focus");

    expect(focus["filter"]).toContain("blur(");
    expect(focus["opacity"]).toBe("0");
    expect(focus["animation"]).toContain("visualization-loading-clarify");
    expect(focus["animation"]).toContain("200ms");
    expect(declarations(".visualization-loading__pulse")["animation"]).toContain("200ms");
  });

  it("lifts the frost off a ready preview after the same 200ms beat", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<VisualizationLoading />);
    rerender(<VisualizationLoading exiting />);

    const pane = container.querySelector(".visualization-loading");
    expect(pane).toHaveAttribute("data-exiting", "true");
    
    expect(pane).not.toHaveAttribute("role");
    expect(declarations(".visualization-loading[data-exiting]")["animation"]).toContain("200ms");

    act(() => {
      vi.advanceTimersByTime(459);
    });
    expect(container.querySelector(".visualization-loading")).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(container.querySelector(".visualization-loading")).toBeNull();
  });

  it("keeps the placeholder readable when reduced motion is requested", () => {
    const reduced = declarations(
      ".visualization-loading__focus",
      "(prefers-reduced-motion: reduce)",
    );

    expect(reduced["animation"]).toBe("none");
    expect(reduced["opacity"]).toBe("1");
    expect(reduced["filter"]).toBe("none");
  });
});
