import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { ThinkingStateMark } from "../ThinkingStateMark";
import { THINKING_STATE_LIVE, THINKING_STATE_STATIC } from "../marks";
import { __resetSmilPlaybackForTests } from "../smilPlayback";

afterEach(() => {
  __resetSmilPlaybackForTests();
  vi.unstubAllGlobals();
});

describe("ThinkingStateMark", () => {
  it("renders a static pose without SMIL when the row is finished", () => {
    const { getByTestId } = render(<ThinkingStateMark state="think" />);
    const mark = getByTestId("thinking-state-mark");
    expect(mark).toHaveAttribute("data-state", "think");
    expect(mark).not.toHaveAttribute("data-live");
    expect(mark).not.toHaveAttribute("data-motion-keep");
    expect(THINKING_STATE_STATIC.think).toContain("<circle");
    expect(THINKING_STATE_STATIC.think).not.toContain("<animate");
  });

  it("inlines the live SMIL for an in-flight think chip", () => {
    const { getByTestId } = render(<ThinkingStateMark state="think" live />);
    const mark = getByTestId("thinking-state-mark");
    expect(mark).toHaveAttribute("data-live", "true");
    expect(mark).toHaveAttribute("data-motion-keep");
    expect(THINKING_STATE_LIVE.think).toContain("animateMotion");
  });

  it("stays static when the reader prefers reduced motion", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    const { getByTestId } = render(<ThinkingStateMark state="think" live />);
    const mark = getByTestId("thinking-state-mark");
    expect(mark).not.toHaveAttribute("data-live");
    expect(mark).not.toHaveAttribute("data-motion-keep");
  });
});
