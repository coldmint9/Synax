import { afterEach, expect, it, vi } from "vitest";
import { bindThinkingBubbleMotion } from "../thinkingBubbleMotion";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("repeats short gestures during the same stage and releases the timer when no face is visible", () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let reportVisibility: (visible: boolean) => void = () => {};
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      reportVisibility = visible => callback([{ isIntersecting: visible }]);
    }
    observe() {}
    disconnect() {}
  });

  const row = document.createElement("div");
  row.innerHTML = '<span class="q-avatar"><svg><g class="q-avatar__eyes"></g></svg></span>';
  const turn = vi.fn(() => ({ cancel: vi.fn() }));
  const eyeMotion = vi.fn(() => ({ cancel: vi.fn() }));
  Object.assign(row.querySelector(".q-avatar")!, { animate: turn });
  Object.assign(row.querySelector(".q-avatar__eyes")!, { animate: eyeMotion });
  const release = bindThinkingBubbleMotion(row);
  try {
    reportVisibility(true);
    expect(turn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3400);
    expect(eyeMotion).toHaveBeenCalledTimes(1); 
    vi.advanceTimersByTime(2600);
    expect(eyeMotion).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(6000);
    expect(turn).toHaveBeenCalledTimes(2);

    reportVisibility(false);
    expect(vi.getTimerCount()).toBe(0);
    reportVisibility(true);
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    release?.();
  }
  expect(vi.getTimerCount()).toBe(0);
});
