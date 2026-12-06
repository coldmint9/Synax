import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  LINE_LAND_MS,
  MAX_PENDING_LINES,
  useStreamingText,
  useStreamingTextRef,
} from "../useStreamingText";
import { frameTickerResetForTests } from "../../../shared/core/frameTicker";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "requestAnimationFrame", "cancelAnimationFrame"] });
});
afterEach(() => { cleanup(); frameTickerResetForTests(); vi.restoreAllMocks(); vi.useRealTimers(); });
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("lands a burst one line at a time and stops when caught up", () => {
  const text = "第一行\n第二行\n第三行\n";
  const view = renderHook(({ text }) => useStreamingText(text, true), {
    initialProps: { text: "第一行\n" },
  });
  
  expect(view.result.current).toBe("第一行\n");
  view.rerender({ text });
  advance(16);
  expect(view.result.current).toBe("第一行\n第二行\n");
  advance(16);
  expect(view.result.current).toBe("第一行\n第二行\n");
  advance(16);
  expect(view.result.current).toBe("第一行\n第二行\n");
  for (let index = 0; index < 20; index++) advance(32);
  expect(view.result.current).toBe(text);
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps landing during faster-than-frame arrivals without trailing the model", () => {
  const view = renderHook(({ text }) => useStreamingText(text, true), { initialProps: { text: "" } });
  let text = "";
  for (let index = 0; index < 30; index++) {
    text += `line ${index}\n`;
    view.rerender({ text });
    advance(8);
  }
  expect(view.result.current.length).toBeGreaterThan(0);
  advance(LINE_LAND_MS * 32 + 64);
  expect(view.result.current).toBe(text);
  expect(vi.getTimerCount()).toBe(0);
});

it("never cuts a line in the middle of a grapheme", () => {
  const text = "第一行 👨‍👩‍👧‍👦\n第二行 e\u0301\n第三行";
  const view = renderHook(() => useStreamingText(text, true));
  
  expect(view.result.current).toBe("第一行 👨‍👩‍👧‍👦\n第二行 e\u0301\n");
});

it("flushes immediately on completion and clears a replaced retry", () => {
  const view = renderHook(({ text, streaming }) => useStreamingText(text, streaming), {
    initialProps: { text: "Old line\n".repeat(20), streaming: true },
  });
  advance(32);
  view.rerender({ text: "New attempt", streaming: true });
  expect(view.result.current).not.toContain("Old");
  view.rerender({ text: "New attempt: finished", streaming: false });
  expect(view.result.current).toBe("New attempt: finished");
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds a huge burst so the reply never trails the model", () => {
  const text = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n") + "\n";
  const view = renderHook(({ text }) => useStreamingText(text, true), { initialProps: { text: "" } });
  view.rerender({ text });
  const landed = view.result.current.split("\n").filter(Boolean);
  expect(landed).toHaveLength(40 - MAX_PENDING_LINES);
  advance(LINE_LAND_MS * 40);
  expect(view.result.current).toBe(text);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not animate historical content, reduced motion, or a hidden window", () => {
  const history = renderHook(() => useStreamingText("History", false));
  expect(history.result.current).toBe("History");
  expect(vi.getTimerCount()).toBe(0);
  const matchMedia = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...matchMedia(query), matches: true }));
  const reduced = renderHook(() => useStreamingText("Reduced line\nSecond", true));
  expect(reduced.result.current).toBe("Reduced line\nSecond");
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
  const live = renderHook(({ text }) => useStreamingText(text, true), { initialProps: { text: "" } });
  live.rerender({ text: "a\nb\nc\n" });
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(live.result.current).toBe("a\nb\nc\n");
  expect(vi.getTimerCount()).toBe(0);
});

it("shows a mounted mid-stream reply synchronously and lands later packets one by one", () => {
  const view = renderHook(({ text }) => useStreamingText(text, true), {
    initialProps: { text: "首个 token\n" },
  });
  expect(view.result.current).toBe("首个 token\n");
  expect(vi.getTimerCount()).toBe(0);
  view.rerender({ text: "首个 token\n后续一行\n再一行\n" });
  expect(view.result.current).toBe("首个 token\n");
  advance(16);
  expect(view.result.current).toBe("首个 token\n后续一行\n");
  for (let index = 0; index < 20; index++) advance(32);
  expect(view.result.current).toBe("首个 token\n后续一行\n再一行\n");
});

it("holds the next line back so a packet never lands two lines in one frame", () => {
  const view = renderHook(({ text }) => useStreamingText(text, true), { initialProps: { text: "" } });
  view.rerender({ text: "a\nb\nc\n" });
  advance(16);
  expect(view.result.current).toBe("a\n");
  advance(16);
  expect(view.result.current).toBe("a\n");
  advance(LINE_LAND_MS);
  expect(view.result.current).toBe("a\nb\n");
});

function DirectText({
  text,
  streaming,
  onRender,
}: {
  text: string;
  streaming: boolean;
  onRender: () => void;
}) {
  onRender();
  const textRef = useStreamingTextRef(text, streaming, false);
  return <div data-testid="direct" ref={textRef} />;
}

it("writes plain text straight into a text node without committing per frame", () => {
  const text = "这是持续输出的回复，包含中文和英文 streaming output。";
  const onRender = vi.fn();
  const view = render(<DirectText text="这" streaming onRender={onRender} />);
  const host = view.getByTestId("direct");
  expect(host.textContent).toBe("这");
  expect(host.firstChild?.nodeType).toBe(Node.TEXT_NODE);

  view.rerender(<DirectText text={text} streaming onRender={onRender} />);
  const renders = onRender.mock.calls.length;
  advance(32);
  expect(host.textContent!.length).toBeGreaterThan(1);
  expect(host.textContent!.length).toBeLessThan(text.length);
  
  expect(onRender).toHaveBeenCalledTimes(renders);
  advance(160);
  expect(host.textContent).toBe(text);
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps direct grapheme boundaries and flushes on completion or a hidden window", () => {
  const clusters = ["你", "👨‍👩‍👧‍👦", "e\u0301", "🇨🇳", "👍🏽", "好"];
  const text = clusters.join("");
  const boundaries = new Set(clusters.map((_, index) => clusters.slice(0, index + 1).join("")));
  const noop = () => {};
  const view = render(<DirectText text={clusters[0]} streaming onRender={noop} />);
  const host = view.getByTestId("direct");
  view.rerender(<DirectText text={text} streaming onRender={noop} />);
  for (let index = 0; index < 8; index++) {
    advance(16);
    if (host.textContent) expect(boundaries.has(host.textContent)).toBe(true);
  }
  expect(host.textContent).toBe(text);

  view.rerender(<DirectText text={text + " 后续"} streaming onRender={noop} />);
  advance(16);
  expect(host.textContent).not.toBe(text + " 后续");
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(host.textContent).toBe(text + " 后续");
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();

  view.rerender(<DirectText text={text + " 后续完成"} streaming={false} onRender={noop} />);
  expect(host.textContent).toBe(text + " 后续完成");
  expect(vi.getTimerCount()).toBe(0);
});
