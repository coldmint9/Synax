import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  KeepRunningOnLock,
  RUNTIME_ACTIVITY_MESSAGE,
  runningSessionsFromMessage,
} from "./keep-running-on-lock";

let blocker: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
let keepRunning: KeepRunningOnLock;
let window: { setBackgroundThrottling: ReturnType<typeof vi.fn> };

beforeEach(() => {
  blocker = { start: vi.fn(() => 7), stop: vi.fn() };
  keepRunning = new KeepRunningOnLock(blocker);
  window = { setBackgroundThrottling: vi.fn() };
});

describe("keep running on lock", () => {
  it("holds nothing while the user has not opted in", () => {
    keepRunning.setRunningSessions(1);
    expect(blocker.start).not.toHaveBeenCalled();
    keepRunning.applyTo(window);
    expect(window.setBackgroundThrottling).toHaveBeenCalledWith(true);
  });

  it("holds no assertion while nothing is running", () => {
    expect(keepRunning.setEnabled(true)).toBe(true);
    keepRunning.setRunningSessions(0);
    expect(blocker.start).not.toHaveBeenCalled();
    expect(keepRunning.awake).toBe(false);
    keepRunning.applyTo(window);
    
    
    expect(window.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
  });

  it("holds one assertion while a session runs and releases it afterwards", () => {
    keepRunning.setEnabled(true);
    keepRunning.setRunningSessions(1);
    keepRunning.setRunningSessions(2);
    expect(blocker.start).toHaveBeenCalledOnce();
    expect(blocker.start).toHaveBeenCalledWith("prevent-app-suspension");
    expect(keepRunning.awake).toBe(true);

    keepRunning.setRunningSessions(0);
    expect(blocker.stop).toHaveBeenCalledWith(7);
    expect(keepRunning.awake).toBe(false);

    
    keepRunning.setRunningSessions(1);
    expect(blocker.start).toHaveBeenCalledTimes(2);
    keepRunning.setRunningSessions(0);
    expect(blocker.stop).toHaveBeenCalledTimes(2);
  });

  it("releases the assertion when the user turns the setting off", () => {
    keepRunning.setEnabled(true);
    keepRunning.setRunningSessions(1);
    expect(keepRunning.setEnabled(false)).toBe(false);
    expect(blocker.stop).toHaveBeenCalledWith(7);
    expect(keepRunning.awake).toBe(false);

    keepRunning.setRunningSessions(3);
    expect(blocker.start).toHaveBeenCalledOnce();
  });

  it("treats anything but true as off and a non-count as idle", () => {
    keepRunning.setEnabled("yes");
    expect(keepRunning.enabled).toBe(false);
    keepRunning.setEnabled(true);
    keepRunning.setRunningSessions("2");
    expect(blocker.start).not.toHaveBeenCalled();
    keepRunning.setRunningSessions(-1);
    expect(blocker.start).not.toHaveBeenCalled();
  });

  it("re-applies the throttling state to a window that was recreated", () => {
    keepRunning.setEnabled(true);
    const reopened = { setBackgroundThrottling: vi.fn() };
    keepRunning.applyTo(reopened);
    expect(reopened.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
    keepRunning.setRunningSessions(1);
    expect(reopened.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
  });

  it("throttles again as soon as the last run ends", () => {
    keepRunning.setEnabled(true);
    keepRunning.applyTo(window);
    keepRunning.setRunningSessions(1);
    expect(window.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
    keepRunning.setRunningSessions(0);
    expect(window.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
  });

  it("reports runtime work as busy regardless of the sleep setting", () => {
    expect(keepRunning.busy).toBe(false);
    keepRunning.setRunningSessions(2);
    expect(keepRunning.busy).toBe(true);
    expect(blocker.start).not.toHaveBeenCalled();
    keepRunning.setRunningSessions(0);
    expect(keepRunning.busy).toBe(false);
  });

  it("releases the assertion on quit", () => {
    keepRunning.setEnabled(true);
    keepRunning.setRunningSessions(1);
    keepRunning.dispose();
    expect(blocker.stop).toHaveBeenCalledWith(7);
    expect(keepRunning.awake).toBe(false);
  });
});

describe("runtime activity message", () => {
  it("reads the running-session count", () => {
    expect(
      runningSessionsFromMessage({
        type: RUNTIME_ACTIVITY_MESSAGE,
        payload: { running: 2 },
      }),
    ).toBe(2);
    expect(
      runningSessionsFromMessage({ type: RUNTIME_ACTIVITY_MESSAGE, payload: { running: 0 } }),
    ).toBe(0);
  });

  it("ignores other messages and malformed counts", () => {
    expect(runningSessionsFromMessage(null)).toBeNull();
    expect(runningSessionsFromMessage("synax:runtime-activity")).toBeNull();
    expect(
      runningSessionsFromMessage({ type: "synax:session-notification", payload: { running: 1 } }),
    ).toBeNull();
    expect(
      runningSessionsFromMessage({ type: RUNTIME_ACTIVITY_MESSAGE, payload: {} }),
    ).toBeNull();
    expect(
      runningSessionsFromMessage({ type: RUNTIME_ACTIVITY_MESSAGE, payload: { running: -1 } }),
    ).toBeNull();
    expect(
      runningSessionsFromMessage({ type: RUNTIME_ACTIVITY_MESSAGE, payload: { running: Number.NaN } }),
    ).toBeNull();
  });
});
