import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { secondSnapshot, subscribeSecond } from "./secondClock";

const subscriptions: Array<() => void> = [];
let hidden = false;

function subscribe(listener: () => void): () => void {
  const unsubscribe = subscribeSecond(listener);
  subscriptions.push(unsubscribe);
  return unsubscribe;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 16, 14, 30, 0, 0));
  hidden = false;
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
});

afterEach(() => {
  
  for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "hidden");
});

describe("secondClock", () => {
  it("starts one interval on the first subscriber and stops it with the last", () => {
    const startSpy = vi.spyOn(globalThis, "setInterval");
    const stopSpy = vi.spyOn(globalThis, "clearInterval");

    const first = subscribe(() => {});
    const second = subscribe(() => {});
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    first();
    expect(stopSpy).not.toHaveBeenCalled();
    second();
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    startSpy.mockRestore();
    stopSpy.mockRestore();
  });

  it("notifies every subscriber once per second", () => {
    const a = vi.fn();
    const b = vi.fn();
    subscribe(a);
    subscribe(b);

    vi.advanceTimersByTime(1000);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2000);
    expect(a).toHaveBeenCalledTimes(3);
    expect(b).toHaveBeenCalledTimes(3);
  });

  it("keeps the snapshot for a whole second and advances after one", () => {
    const stop = subscribe(() => {});
    const start = secondSnapshot();
    expect(secondSnapshot()).toBe(start);

    vi.advanceTimersByTime(999);
    expect(secondSnapshot()).toBe(start);

    vi.advanceTimersByTime(1);
    expect(secondSnapshot()).toBe(start + 1000);
    stop();
  });

  it("pauses while the document is hidden and catches up when visible again", () => {
    const listener = vi.fn();
    subscribe(listener);

    vi.advanceTimersByTime(1000);
    expect(listener).toHaveBeenCalledTimes(1);

    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(listener).toHaveBeenCalledTimes(1);

    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(1);
    
    expect(listener).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1000);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("does not start an interval for a subscriber that joins while hidden", () => {
    hidden = true;
    const listener = vi.fn();
    subscribe(listener);
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(3000);
    expect(listener).not.toHaveBeenCalled();

    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("binds the visibility listener only while it has subscribers", () => {
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");

    const first = subscribe(() => {});
    const second = subscribe(() => {});
    expect(addSpy.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);

    first();
    second();
    expect(removeSpy.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(1);

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });
});
