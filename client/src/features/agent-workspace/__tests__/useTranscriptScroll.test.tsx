import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentSessionStore as store } from "../state/agentSessionStore";
import { useTranscriptScroll } from "../useTranscriptScroll";
import { flushTranscriptMotion } from "../transcriptMotion";



beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); store.setState(store.getInitialState()); });


const settleFrames = () =>
  act(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });

it("keeps a first visit pinned when layout scroll events precede resize delivery", async () => {
  let onResize!: ResizeObserverCallback;
  const observe = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        onResize = callback;
      }
      observe = observe;
      disconnect() {}
    },
  );
  const element = document.createElement("div");
  const content = element.appendChild(document.createElement("div"));
  let height = 1200;
  let viewportHeight = 500;
  let top = 0;
  Object.defineProperties(element, {
    scrollHeight: { get: () => height },
    clientHeight: { get: () => viewportHeight },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, height - viewportHeight));
      },
    },
  });
  const ref = { current: element };
  const { rerender } = renderHook(
    ({ id, ready }) => useTranscriptScroll(ref, id, undefined, ready),
    { initialProps: { id: "layout-first", ready: false } },
  );
  expect(top).toBe(0);
  rerender({ id: "layout-first", ready: true });
  await settleFrames();
  expect(top).toBe(700);
  expect(observe).toHaveBeenCalledWith(content);
  expect(observe).toHaveBeenCalledWith(element);
  act(() => {
    height = 2400;
    element.dispatchEvent(new Event("scroll"));
    onResize([], {} as ResizeObserver);
    flushTranscriptMotion(element);
  });
  expect(top).toBe(1900);
  act(() => {
    viewportHeight = 300;
    element.dispatchEvent(new Event("scroll"));
    onResize([], {} as ResizeObserver);
    flushTranscriptMotion(element);
  });
  expect(top).toBe(2100);
  act(() => {
    height = 1800;
    element.scrollTop = top;
    element.dispatchEvent(new Event("scroll"));
    height = 2400;
    onResize([], {} as ResizeObserver);
    flushTranscriptMotion(element);
  });
  expect(top).toBe(2100);
  rerender({ id: "layout-second", ready: true });
  await settleFrames();
  expect(top).toBe(2100);
  act(() => {
    element.dispatchEvent(new Event("wheel"));
    element.scrollTop = 320;
    element.dispatchEvent(new Event("scroll"));
  });
  rerender({ id: "layout-first", ready: true });
  await settleFrames();
  expect(top).toBe(2100);
  rerender({ id: "layout-second", ready: true });
  await settleFrames();
  expect(top).toBe(320);
  act(() => {
    height = 3000;
    onResize([], {} as ResizeObserver);
    flushTranscriptMotion(element);
  });
  expect(top).toBe(320);
});

it("restores reading position across session switches and does not restore into a skeleton", async () => {
  const element = document.createElement("div");
  element.appendChild(document.createElement("div"));
  Object.defineProperties(element, {
    scrollHeight: { value: 2000 },
    clientHeight: { value: 500 },
  });
  const ref = { current: element };
  const onReading = vi.fn();
  const { rerender, unmount } = renderHook(
    ({ id, ready }) => useTranscriptScroll(ref, id, onReading, ready),
    { initialProps: { id: "scroll-a", ready: true } },
  );
  await settleFrames();
  expect(element.scrollTop).toBe(2000);
  act(() => {
    element.dispatchEvent(new Event("wheel"));
    element.scrollTop = 320;
    element.dispatchEvent(new Event("scroll"));
  });
  rerender({ id: "scroll-b", ready: false });
  element.scrollTop = 0;
  rerender({ id: "scroll-b", ready: true });
  await settleFrames();
  expect(element.scrollTop).toBe(2000);
  rerender({ id: "scroll-a", ready: true });
  await settleFrames();
  expect(element.scrollTop).toBe(320);
  expect(onReading).toHaveBeenLastCalledWith(true);
  unmount();
});

it("does not jump to the bottom when the reader expands a plan or question", () => {
  let onResize!: ResizeObserverCallback;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        onResize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const element = document.createElement("div");
  const content = document.createElement("div");
  content.innerHTML =
    "<details><summary>Plan details</summary><div>Steps</div></details>";
  element.appendChild(content);
  Object.defineProperties(element, {
    scrollHeight: { value: 1200, configurable: true },
    clientHeight: { value: 500 },
  });
  const onReading = vi.fn();
  const { unmount } = renderHook(() =>
    useTranscriptScroll({ current: element }, "disclosure-scroll", onReading),
  );
  element.scrollTop = 700;
  act(() => {
    content.querySelector("summary")!.click();
    Object.defineProperty(element, "scrollHeight", { value: 2000 });
    onResize([], {} as ResizeObserver);
    flushTranscriptMotion(element);
  });
  expect(element.scrollTop).toBe(700);
  expect(onReading).toHaveBeenLastCalledWith(true);
  unmount();
});

it("scrollToBottom(force) re-pins and lands on the bottom after the user scrolled up", async () => {
  const element = document.createElement("div");
  element.appendChild(document.createElement("div"));
  let scrollHeight = 2000;
  Object.defineProperties(element, {
    scrollHeight: { get: () => scrollHeight, configurable: true },
    clientHeight: { value: 500 },
  });
  const ref = { current: element };
  const { result } = renderHook(() =>
    useTranscriptScroll(ref, "force-scroll"),
  );
  await settleFrames();
  expect(element.scrollTop).toBe(2000);
  act(() => {
    element.dispatchEvent(new Event("wheel"));
    element.scrollTop = 320;
    element.dispatchEvent(new Event("scroll"));
  });
  act(() => {
    scrollHeight = 3000;
    result.current.scrollToBottom(true);
    flushTranscriptMotion(element);
  });
  expect(element.scrollTop).toBe(2500);
});

it("scrollToBottom without force stays put while the user reads history", async () => {
  const element = document.createElement("div");
  element.appendChild(document.createElement("div"));
  Object.defineProperties(element, {
    scrollHeight: { value: 2000, configurable: true },
    clientHeight: { value: 500 },
  });
  const ref = { current: element };
  const { result } = renderHook(() =>
    useTranscriptScroll(ref, "nofollow-scroll"),
  );
  await settleFrames();
  act(() => {
    
    element.scrollTop = 320;
    element.dispatchEvent(new Event("scroll"));
  });
  act(() => {
    result.current.scrollToBottom(false);
    flushTranscriptMotion(element);
  });
  expect(element.scrollTop).toBe(320);
  act(() => {
    result.current.scrollToBottom(true);
    flushTranscriptMotion(element);
  });
  expect(element.scrollTop).toBe(1500);
});

it("scrollToBottom(force) ends history-reading mode", async () => {
  const element = document.createElement("div");
  element.appendChild(document.createElement("div"));
  Object.defineProperties(element, {
    scrollHeight: { value: 2000 },
    clientHeight: { value: 500 },
  });
  const ref = { current: element };
  const onReading = vi.fn();
  const { result } = renderHook(() =>
    useTranscriptScroll(ref, "reading-scroll", onReading),
  );
  await settleFrames();
  act(() => {
    element.dispatchEvent(new Event("wheel"));
    element.scrollTop = 100;
    element.dispatchEvent(new Event("scroll"));
  });
  expect(onReading).toHaveBeenLastCalledWith(true);
  act(() => {
    result.current.scrollToBottom(true);
    flushTranscriptMotion(element);
  });
  expect(onReading).toHaveBeenLastCalledWith(false);
  expect(element.scrollTop).toBe(1500);
});


it("lands a row that arrives in one commit in the same write, and keeps token growth instant", () => {
  vi.useFakeTimers();
  let onResize!: ResizeObserverCallback;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        onResize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: false }));

  const build = () => {
    const element = document.createElement("div");
    element.appendChild(document.createElement("div"));
    const writes: number[] = [];
    let top = 0;
    const scrollTo = vi.fn();
    Object.defineProperty(element, "scrollHeight", { get: () => height, configurable: true });
    Object.defineProperty(element, "clientHeight", { value: 500, configurable: true });
    Object.defineProperty(element, "scrollTop", {
      get: () => top,
      set: (value: number) => {
        writes.push(value);
        top = Math.max(0, Math.min(value, height - 500));
      },
      configurable: true,
    });
    element.scrollTo = scrollTo as unknown as Element["scrollTo"];
    return { element, writes, scrollTo };
  };

  let height = 1200;
  const row = build();
  const first = renderHook(() => useTranscriptScroll({ current: row.element }, "smooth-row"));
  act(() => vi.advanceTimersByTime(64));
  act(() => {
    
    height = 1600;
    onResize([], {} as ResizeObserver);
    flushTranscriptMotion(row.element);
  });
  
  
  expect(row.scrollTo).not.toHaveBeenCalled();
  expect(row.writes.at(-1)).toBe(1100);
  first.unmount();

  height = 1200;
  const token = build();
  const second = renderHook(() => useTranscriptScroll({ current: token.element }, "smooth-token"));
  act(() => vi.advanceTimersByTime(64));
  act(() => {
    
    height = 1208;
    onResize([], {} as ResizeObserver);
    flushTranscriptMotion(token.element);
  });
  expect(token.scrollTo).not.toHaveBeenCalled();
  expect(token.writes.at(-1)).toBe(708);
  second.unmount();
  vi.unstubAllGlobals();
});

it("keeps the bottom pin when the reader toggles the call-record list", async () => {
  let onResize!: ResizeObserverCallback;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        onResize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const element = document.createElement("div");
  const content = document.createElement("div");
  content.innerHTML =
    '<button type="button" aria-expanded="true" data-activity-toggle>运行了命令</button>';
  element.appendChild(content);
  let height = 1200;
  let top = 0;
  Object.defineProperties(element, {
    scrollHeight: { get: () => height },
    clientHeight: { get: () => 500 },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, height - 500));
      },
    },
  });
  const onReading = vi.fn();
  const { unmount } = renderHook(() =>
    useTranscriptScroll({ current: element }, "activity-toggle-scroll", onReading),
  );
  await settleFrames();
  expect(top).toBe(700);
  act(() => {
    
    content.querySelector("button")!.click();
    height = 900;
    onResize([], {} as ResizeObserver);
    flushTranscriptMotion(element);
    height = 1400;
    onResize([], {} as ResizeObserver);
    flushTranscriptMotion(element);
  });
  
  expect(onReading).toHaveBeenLastCalledWith(false);
  expect(top).toBe(900);
  unmount();
});

it("restores a reading position after the visit prepended cached history", async () => {
  const element = document.createElement("div");
  element.appendChild(document.createElement("div"));
  Object.defineProperties(element, {
    scrollHeight: { value: 3000 }, clientHeight: { value: 500 },
  });
  const entry = { messages: [{ id: "recent" }] } as never;
  store.setState({ selectedSessionId: "prefilled-a", sessionDetailCache: { "prefilled-a": entry } });
  const ref = { current: element };
  const { rerender } = renderHook(({ id }) => useTranscriptScroll(ref, id),
    { initialProps: { id: "prefilled-a" } });
  act(() => {
    store.setState({ sessionDetailCache: { "prefilled-a": { messages: [{ id: "older" }, { id: "recent" }] } as never } });
    element.dispatchEvent(new Event("wheel"));
    element.scrollTop = 750;
    element.dispatchEvent(new Event("scroll"));
    store.setState({ selectedSessionId: "prefilled-b" });
  });
  rerender({ id: "prefilled-b" });
  act(() => store.setState({ selectedSessionId: "prefilled-a" }));
  rerender({ id: "prefilled-a" });
  await settleFrames();
  expect(element.scrollTop).toBe(750);
});
