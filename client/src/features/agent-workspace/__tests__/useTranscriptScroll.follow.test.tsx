import { act, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTranscriptScroll } from "../useTranscriptScroll";
import * as virtualWindow from "../TimelineVirtualWindow";
import { flushTranscriptMotion } from "../transcriptMotion";















let resize: (() => void) | null = null;

class StubResizeObserver {
  constructor(callback: () => void) {
    resize = callback;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

interface Harness {
  scrollToBottom: (force?: boolean) => void;
  isRestoring: () => boolean;
  writes: number[];
  smooth: Array<{ top: number; behavior?: ScrollBehavior }>;
  grow: (delta: number) => void;
  readFrom: (top: number) => void;
  switchSession: (sessionId: string) => void;
  prepare: (pending: boolean) => void;
  wheel: () => void;
}

const CLIENT_HEIGHT = 300;
let visit = 0;

function mount(initial: { top: number; height: number }, settle = true): Harness {
  let height = initial.height;
  let top = initial.top;
  const writes: number[] = [];
  const smooth: Array<{ top: number; behavior?: ScrollBehavior }> = [];
  const holder: {
    controller?: {
      scrollToBottom: (force?: boolean) => void;
      isRestoring: boolean;
    };
  } = {};

  function install(node: HTMLDivElement | null) {
    if (!node) return;
    Object.defineProperty(node, "clientHeight", {
      configurable: true,
      get: () => CLIENT_HEIGHT,
    });
    Object.defineProperty(node, "scrollHeight", {
      configurable: true,
      get: () => height,
    });
    Object.defineProperty(node, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        writes.push(value);
        top = Math.max(0, Math.min(value, height - CLIENT_HEIGHT));
      },
    });
    node.scrollTo = ((options: { top: number; behavior?: ScrollBehavior }) => {
      smooth.push(options);
    }) as never;
  }

  function Probe({ sessionId }: { sessionId: string }) {
    const ref = useRef<HTMLDivElement>(null);
    holder.controller = useTranscriptScroll(ref, sessionId, undefined, true);
    
    return <div ref={(node) => { install(node); (ref as { current: HTMLDivElement | null }).current = node; }} />;
  }

  const { container, rerender } = render(<Probe sessionId={`follow-${++visit}`} />);
  const element = container.firstElementChild as HTMLDivElement;
  expect(holder.controller).toBeTruthy();
  if (settle) act(() => vi.advanceTimersByTime(64));

  writes.length = 0;
  smooth.length = 0;

  return {
    scrollToBottom: (force) => {
      holder.controller!.scrollToBottom(force);
      flushTranscriptMotion(element);
    },
    isRestoring: () => holder.controller!.isRestoring,
    writes,
    smooth,
    grow: (delta) => {
      height += delta;
      act(() => resize?.());
      flushTranscriptMotion(element);
    },
    readFrom: (next) => {
      top = next;
      fireEvent.scroll(element);
    },
    switchSession: (sessionId) => rerender(<Probe sessionId={sessionId} />),
    prepare: (pending) => { element.dataset.preparing = String(pending); },
    wheel: () => fireEvent.wheel(element, { deltaY: -50 }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resize = null;
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("lands a row at the tail in the write that follows it", () => {
  const harness = mount({ top: 700, height: 1000 });
  harness.grow(48);
  expect(harness.smooth).toEqual([]);
  expect(harness.writes).toEqual([748]);
});

it("keeps token-sized growth instant so the tail never trails the stream", () => {
  const harness = mount({ top: 700, height: 1000 });
  harness.grow(9);
  expect(harness.smooth).toEqual([]);
  expect(harness.writes.at(-1)).toBe(709);
});

it("lands the tail again when a second packet arrives", () => {
  const harness = mount({ top: 700, height: 1000 });
  harness.grow(48);
  harness.grow(6);
  expect(harness.smooth).toEqual([]);
  expect(harness.writes).toEqual([748, 754]);
});

it("uses the virtual jump only when returning from history", () => {
  const jump = vi.spyOn(virtualWindow, "scrollTranscriptToEnd").mockReturnValue(true);
  try {
    const harness = mount({ top: 700, height: 1000 });
    harness.grow(45);
    act(() => harness.scrollToBottom(true)); 
    expect(jump).not.toHaveBeenCalled();
    expect(harness.writes).toEqual([745]);

    harness.wheel();
    harness.readFrom(120);
    act(() => harness.scrollToBottom(true));
    expect(jump).toHaveBeenCalledOnce();
  } finally {
    jump.mockRestore();
  }
});

it("still snaps when the reader returns to the live edge from history", () => {
  const harness = mount({ top: 700, height: 4000 });
  harness.readFrom(120);
  act(() => harness.scrollToBottom(true));
  expect(harness.smooth).toEqual([]);
  expect(harness.writes.at(-1)).toBe(3700);
});

it("does not follow growth while the reader is browsing history", () => {
  const harness = mount({ top: 700, height: 4000 });
  harness.readFrom(120);
  harness.grow(48);
  expect(harness.smooth).toEqual([]);
  expect(harness.writes).toEqual([]);
});

it("settles measured history at the bottom before following live growth", () => {
  const harness = mount({ top: 700, height: 1000 }, false);
  harness.grow(48);
  act(() => vi.advanceTimersByTime(16));
  harness.grow(96);
  act(() => vi.advanceTimersByTime(64));
  expect(harness.smooth).toEqual([]);
  expect(harness.writes.at(-1)).toBe(844);

  harness.writes.length = 0;
  harness.grow(48);
  expect(harness.smooth).toEqual([]);
  expect(harness.writes).toEqual([892]);
});

it("writes nothing more when repeated resize delivery finds the tail landed", () => {
  const harness = mount({ top: 700, height: 1000 });
  harness.grow(48);
  harness.grow(0);
  harness.grow(0);
  expect(harness.smooth).toEqual([]);
  expect(harness.writes).toEqual([748]);
});

it("keeps following growth after a late switch preparation clears", () => {
  const harness = mount({ top: 700, height: 1000 });
  harness.prepare(true);
  harness.grow(48);
  expect(harness.smooth).toEqual([]);
  expect(harness.writes.at(-1)).toBe(748);
  harness.prepare(false);
  harness.grow(48);
  expect(harness.smooth).toEqual([]);
  expect(harness.writes.at(-1)).toBe(796);
});

it("allows returning to the same bottom after a wheel gesture", () => {
  const harness = mount({ top: 700, height: 1000 });
  harness.grow(48);
  harness.wheel();
  harness.readFrom(650);
  act(() => harness.scrollToBottom(true));
  expect(harness.smooth).toEqual([]);
  expect(harness.writes.at(-1)).toBe(748);
});

it("ignores a queued resize from the previous session after a switch", () => {
  const harness = mount({ top: 700, height: 1000 });
  harness.grow(48);
  const previousResize = resize;
  harness.switchSession("s2");
  expect(harness.writes).toContain(748);
  harness.smooth.length = 0;
  harness.writes.length = 0;
  act(() => previousResize?.());
  expect(harness.writes).toEqual([]);
  harness.grow(48);
  expect(harness.smooth).toEqual([]);
  expect(harness.writes.at(-1)).toBe(796);
});

it("keeps a switched transcript restoring until its geometry is stable", () => {
  const harness = mount({ top: 700, height: 1000 });
  expect(harness.isRestoring()).toBe(false);

  harness.switchSession("switched");
  expect(harness.isRestoring()).toBe(true);

  act(() => vi.advanceTimersByTime(32));
  expect(harness.isRestoring()).toBe(false);
});
