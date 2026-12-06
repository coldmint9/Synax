import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitUpTo } from "../wait-up-to.js";

describe("waitUpTo", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("returns at the budget while the work is still pending", async () => {
    let settled = false;
    const never = new Promise<void>(() => {});
    void waitUpTo(never, 1_500).then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
  });

  it("returns as soon as fast work settles, before the budget", async () => {
    let settled = false;
    let finish!: () => void;
    const work = new Promise<void>((resolve) => { finish = resolve; });
    void waitUpTo(work, 1_500).then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("swallows a rejection instead of failing the caller", async () => {
    await expect(waitUpTo(Promise.reject(new Error("boom")), 1_500)).resolves.toBeUndefined();
  });
});
