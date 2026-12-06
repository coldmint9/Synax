import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeSecond } from "../../../shared/core/secondClock";
import { ActivityRunClock, formatRunDuration } from "../ActivityRunClock";


vi.mock("../../../shared/core/secondClock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/core/secondClock")>();
  return { ...actual, subscribeSecond: vi.fn(actual.subscribeSecond) };
});

describe("formatRunDuration", () => {
  it.each([
    [0, "0s"],
    [9_000, "9s"],
    [10_000, "10s"],
    [59_000, "59s"],
    [60_000, "1m0s"],
    [130_000, "2m10s"],
    [3_599_000, "59m59s"],
    [3_600_000, "1h0m"],
    [4_980_000, "1h23m"],
  ])("renders %i ms as %s", (ms, text) => {
    expect(formatRunDuration(ms)).toBe(text);
  });
});

describe("activity run clock", () => {
  beforeEach(() => {
    vi.mocked(subscribeSecond).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts the round from its first call and steps once a second", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:20.000Z") });
    const startedAt = Date.parse("2026-01-01T00:00:10.000Z");
    const { container } = render(<ActivityRunClock startedAt={startedAt} running />);
    const readout = () => container.querySelector("[data-testid='session-process-duration']");

    expect(readout()).toHaveTextContent("10s");

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(readout()).toHaveTextContent("11s");

    
    act(() => {
      vi.advanceTimersByTime(50_000);
    });
    expect(readout()).toHaveTextContent("1m1s");
  });

  it("counts from the moment the chip appeared when no call reports a start", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00.000Z") });
    const { container } = render(<ActivityRunClock startedAt={null} running />);

    expect(container.querySelector("[data-testid='session-process-duration']")).toHaveTextContent("0s");

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(container.querySelector("[data-testid='session-process-duration']")).toHaveTextContent("10s");
  });

  it("subscribes to the shared clock once across re-renders", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:20.000Z") });
    const startedAt = Date.parse("2026-01-01T00:00:10.000Z");
    const { container, rerender } = render(<ActivityRunClock startedAt={startedAt} running />);

    rerender(<ActivityRunClock startedAt={startedAt} running />);
    rerender(<ActivityRunClock startedAt={startedAt} running />);

    expect(vi.mocked(subscribeSecond)).toHaveBeenCalledTimes(1);
    
    expect(vi.getTimerCount()).toBe(1);
    expect(container.querySelector("[data-testid='session-process-duration']")).toHaveTextContent("10s");
  });

  it("renders the frozen duration without scheduling an interval when stopped", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:30.000Z") });
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const startedAt = Date.parse("2026-01-01T00:00:00.000Z");
    const { container } = render(<ActivityRunClock startedAt={startedAt} running={false} />);
    const readout = () => container.querySelector("[data-testid='session-process-duration']");

    expect(readout()).toHaveTextContent("30s");
    
    expect(vi.mocked(subscribeSecond)).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(readout()).toHaveTextContent("30s");

    setIntervalSpy.mockRestore();
  });

  it("shares one interval between every running clock", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:30.000Z") });
    const startedAt = Date.parse("2026-01-01T00:00:00.000Z");
    render(
      <>
        <ActivityRunClock startedAt={startedAt} running />
        <ActivityRunClock startedAt={startedAt} running />
      </>,
    );

    expect(vi.mocked(subscribeSecond)).toHaveBeenCalledTimes(2);
    
    expect(vi.getTimerCount()).toBe(1);
  });

  it("leaves the shared clock and freezes the duration when the round stops", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:30.000Z") });
    const startedAt = Date.parse("2026-01-01T00:00:00.000Z");
    const { container, rerender } = render(<ActivityRunClock startedAt={startedAt} running />);
    expect(vi.getTimerCount()).toBe(1);

    rerender(<ActivityRunClock startedAt={startedAt} running={false} />);
    const frozen = container.querySelector("[data-testid='session-process-duration']")?.textContent;
    expect(frozen).toBe("30s");
    
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(container.querySelector("[data-testid='session-process-duration']")).toHaveTextContent(frozen!);
  });
});
