import { afterEach, describe, expect, it, vi } from "vitest";
import { createFrameCoalescer, listen, observeResize } from "../dom";

describe("dom bindings", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("collapses repeated schedules into one frame and cancels pending work", () => {
    vi.useFakeTimers();
    const frame = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation((callback) => {
        return setTimeout(() => callback(performance.now()), 16) as unknown as number;
      });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((handle) => {
      clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
    });

    const step = vi.fn();
    const coalescer = createFrameCoalescer(step);
    coalescer.schedule();
    coalescer.schedule();
    coalescer.schedule();
    vi.advanceTimersByTime(16);
    expect(step).toHaveBeenCalledTimes(1);

    coalescer.schedule();
    coalescer.cancel();
    vi.advanceTimersByTime(16);
    expect(step).toHaveBeenCalledTimes(1);

    coalescer.schedule();
    vi.advanceTimersByTime(16);
    expect(step).toHaveBeenCalledTimes(2);

    frame.mockRestore();
    vi.useRealTimers();
  });

  it("returns a cleanup that disconnects the observer", () => {
    const disconnect = vi.fn();
    const observe = vi.fn();
    class FakeObserver {
      observe = observe;
      disconnect = disconnect;
    }
    vi.stubGlobal("ResizeObserver", FakeObserver);

    const target = document.createElement("div");
    const cleanup = observeResize(target, () => {});
    expect(observe).toHaveBeenCalledWith(target);
    cleanup?.();
    expect(disconnect).toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it("removes the exact listener it added", () => {
    const target = new EventTarget();
    const handler = vi.fn();
    const remove = vi.spyOn(target, "removeEventListener");
    const cleanup = listen(target, "scroll", handler);
    target.dispatchEvent(new Event("scroll"));
    expect(handler).toHaveBeenCalledTimes(1);
    cleanup?.();
    expect(remove).toHaveBeenCalledWith("scroll", handler, undefined);
  });
});
