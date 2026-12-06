import { afterEach, describe, expect, it, vi } from "vitest";
import { acquirePoller, pollerCount, resetPollers } from "../scheduler";

describe("poller scheduler", () => {
  afterEach(() => {
    resetPollers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shares one timer between users and stops after the last release", () => {
    vi.useFakeTimers();
    const tick = vi.fn();
    const releaseFirst = acquirePoller("session:1", 3000, tick);
    const releaseSecond = acquirePoller("session:1", 3000, tick);
    expect(pollerCount()).toBe(1);

    vi.advanceTimersByTime(3000);
    expect(tick).toHaveBeenCalledTimes(1);

    releaseFirst();
    vi.advanceTimersByTime(3000);
    expect(tick).toHaveBeenCalledTimes(2);

    releaseSecond();
    vi.advanceTimersByTime(9000);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(pollerCount()).toBe(0);
  });

  it("runs immediately when asked and ignores duplicate releases", () => {
    vi.useFakeTimers();
    const tick = vi.fn();
    const release = acquirePoller("media:1", 3000, tick, { immediate: true });
    expect(tick).toHaveBeenCalledTimes(1);
    release();
    release();
    expect(pollerCount()).toBe(0);
  });

  it("runs the resume hook only for a poller that actually paused", () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "hidden";
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => visibility === "hidden",
    });

    const onResume = vi.fn();
    const release = acquirePoller("clock:1", 1000, () => {}, { onResume });
    
    expect(vi.getTimerCount()).toBe(0);
    expect(onResume).not.toHaveBeenCalled();

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(onResume).toHaveBeenCalledTimes(1);

    
    document.dispatchEvent(new Event("visibilitychange"));
    expect(onResume).toHaveBeenCalledTimes(1);

    release();
  });

  it("pauses while the document is hidden", () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => visibility === "hidden",
    });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });

    const tick = vi.fn();
    const release = acquirePoller("session:2", 1000, tick);
    vi.advanceTimersByTime(1000);
    expect(tick).toHaveBeenCalledTimes(1);

    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(5000);
    expect(tick).toHaveBeenCalledTimes(1);

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(1000);
    expect(tick).toHaveBeenCalledTimes(2);

    release();
  });
});
