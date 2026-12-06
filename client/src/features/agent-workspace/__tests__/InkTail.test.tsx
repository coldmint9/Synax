import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { InkTail } from "../InkTail";
import {
  advanceInkClock,
  createInkClock,
  INK_MAX_BLOOM_MS,
  INK_PATCH_MS,
} from "../inkTimeline";
import { isInkSettled } from "../inkTimeline";

describe("ink timeline", () => {
  it("keeps a slow stream on one patch per character", () => {
    let clock = createInkClock();
    clock = advanceInkClock(clock, "一", 1000);
    expect(clock.delays).toEqual([0]);
    clock = advanceInkClock(clock, "一二", 1000 + INK_PATCH_MS + 90);
    expect(clock.delays[1]).toBe(0);
  });

  it("puts characters that arrive inside the window into the same patch", () => {
    let clock = createInkClock();
    clock = advanceInkClock(clock, "一二", 1000);
    clock = advanceInkClock(clock, "一二三四", 1040);
    expect(clock.delays.slice(2)).toEqual([-40, -40]);
  });

  it("opens a new patch once the window has passed", () => {
    let clock = createInkClock();
    clock = advanceInkClock(clock, "一二", 1000);
    clock = advanceInkClock(clock, "一二三", 1000 + INK_PATCH_MS);
    expect(clock.delays[2]).toBe(0);
  });

  it("shortens the bloom when patches arrive back to back", () => {
    let fast = createInkClock();
    fast = advanceInkClock(fast, "一", 1000);
    fast = advanceInkClock(fast, "一二", 1110);
    fast = advanceInkClock(fast, "一二三", 1220);

    let slow = createInkClock();
    slow = advanceInkClock(slow, "一", 1000);
    slow = advanceInkClock(slow, "一二", 1300);
    slow = advanceInkClock(slow, "一二三", 1600);

    expect(fast.bloomMs).toBeLessThan(slow.bloomMs);
    expect(slow.bloomMs).toBe(INK_MAX_BLOOM_MS);
  });

  it("restarts the clock when the tail line is replaced", () => {
    let clock = createInkClock();
    clock = advanceInkClock(clock, "旧的一行", 1000);
    clock = advanceInkClock(clock, "新的", 1400);
    expect(clock.delays).toEqual([0, 0]);
  });

  it("settles characters once the bloom is over", () => {
    expect(isInkSettled(0, 400)).toBe(false);
    expect(isInkSettled(-380, 400)).toBe(false);
    expect(isInkSettled(-700, 400)).toBe(true);
    expect(isInkSettled(undefined, 400)).toBe(true);
  });
});

describe("InkTail", () => {
  it("closes a half-typed emphasis run instead of showing its markers", () => {
    const { container } = render(<InkTail text={"打到 **行高"} />);
    expect(container.textContent).toBe("打到 行高");
    expect(container.querySelector("strong")).toHaveTextContent("行高");
  });

  it("renders closed emphasis and code without leaking markers", () => {
    const { container } = render(<InkTail text={"**行高不跳**，见 `code`"} />);
    expect(container.textContent).toBe("行高不跳，见 code");
    expect(container.querySelector("strong")).toHaveTextContent("行高不跳");
    expect(container.querySelector("code")).toHaveTextContent("code");
  });

  it("consumes a heading marker", () => {
    const { container } = render(<InkTail text={"## 结论"} />);
    expect(container.firstElementChild?.tagName).toBe("H2");
    expect(container.textContent).toBe("结论");
  });

  it("draws a list marker without painting the dash", () => {
    const { container } = render(<InkTail text={"- 第一项"} />);
    const tail = container.querySelector(".markdown-stream-tail--item");
    expect(tail).toHaveAttribute("data-marker", "•");
    expect(tail).toHaveTextContent("第一项");
    expect(container.textContent).not.toContain("-");
  });

  it("waits for a block marker to finish before painting anything", () => {
    const { container } = render(<InkTail text={"## "} />);
    expect(container.textContent).toBe("");
  });

  it("wraps a patch as one run so sibling text queries keep working", () => {
    const { container } = render(<InkTail text={"正在输出"} />);
    const spans = container.querySelectorAll(".md-ink");
    expect(spans).toHaveLength(1);
    expect(spans[0]).toHaveTextContent("正在输出");
    expect(spans[0]).toHaveStyle({ animationDelay: "0ms" });
    expect(container.querySelector("p")).toHaveTextContent("正在输出");
  });
});
