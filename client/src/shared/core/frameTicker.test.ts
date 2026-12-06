import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  frameTickerListenerCount,
  subscribeFrame,
  type FrameStep,
} from "./frameTicker";

interface PendingFrame {
  id: number;
  callback: FrameRequestCallback;
}

let pending: PendingFrame[] = [];
let nextFrameId = 1;
let now = 0;
let documentHidden = false;
const subscriptions: Array<() => void> = [];


function subscribe(step: FrameStep): () => void {
  const unsubscribe = subscribeFrame(step);
  subscriptions.push(unsubscribe);
  return unsubscribe;
}


function runFrame(at: number): void {
  const frame = pending.shift();
  if (!frame) throw new Error("expected a scheduled animation frame");
  now = at;
  frame.callback(at);
}

function setDocumentHidden(hidden: boolean): void {
  documentHidden = hidden;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  pending = [];
  nextFrameId = 1;
  now = 0;
  documentHidden = false;
  
  
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => documentHidden,
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((callback: FrameRequestCallback) => {
      const id = nextFrameId++;
      pending.push({ id, callback });
      return id;
    }),
  );
  vi.stubGlobal(
    "cancelAnimationFrame",
    vi.fn((id: number) => {
      pending = pending.filter((frame) => frame.id !== id);
    }),
  );
});

afterEach(() => {
  while (subscriptions.length > 0) subscriptions.pop()!();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (document as unknown as { hidden?: boolean }).hidden;
  expect(frameTickerListenerCount()).toBe(0);
});

describe("frameTicker", () => {
  it("leaves the page untouched until the first subscriber", () => {
    const addListener = vi.spyOn(document, "addEventListener");

    expect(frameTickerListenerCount()).toBe(0);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(pending).toHaveLength(0);
    expect(addListener).not.toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function),
    );
  });

  it("drives every subscriber from one animation frame", () => {
    const first = vi.fn();
    const second = vi.fn();
    const third = vi.fn();
    subscribe(first);
    subscribe(second);
    subscribe(third);

    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(1);

    runFrame(16);

    expect(first).toHaveBeenCalledWith(16, 16);
    expect(second).toHaveBeenCalledWith(16, 16);
    expect(third).toHaveBeenCalledWith(16, 16);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
    expect(pending).toHaveLength(1);
  });

  it("stops the loop and removes the visibility listener on the last unsubscribe", () => {
    const removeListener = vi.spyOn(document, "removeEventListener");
    const unsubscribeFirst = subscribe(vi.fn());
    const unsubscribeSecond = subscribe(vi.fn());
    const scheduledId = pending[0].id;

    unsubscribeFirst();
    expect(cancelAnimationFrame).not.toHaveBeenCalled();
    expect(pending).toHaveLength(1);
    expect(frameTickerListenerCount()).toBe(1);

    unsubscribeSecond();
    expect(cancelAnimationFrame).toHaveBeenCalledWith(scheduledId);
    expect(pending).toHaveLength(0);
    expect(removeListener).toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function),
    );
    expect(frameTickerListenerCount()).toBe(0);

    
    unsubscribeSecond();
    expect(cancelAnimationFrame).toHaveBeenCalledTimes(1);
  });

  it("sleeps while the document is hidden and resumes with a fresh timestamp", () => {
    const step = vi.fn();
    subscribe(step);

    runFrame(16);
    expect(step).toHaveBeenLastCalledWith(16, 16);

    now = 120_000;
    setDocumentHidden(true);
    expect(cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(0);

    
    setDocumentHidden(true);
    expect(pending).toHaveLength(0);

    now = 120_100;
    setDocumentHidden(false);
    expect(pending).toHaveLength(1);
    expect(step).toHaveBeenCalledTimes(1);

    
    
    runFrame(120_108);
    expect(step).toHaveBeenLastCalledWith(120_108, 8);
  });

  it("does not start while the document is already hidden", () => {
    documentHidden = true;
    const step = vi.fn();
    subscribe(step);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(pending).toHaveLength(0);

    documentHidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pending).toHaveLength(1);

    runFrame(16);
    expect(step).toHaveBeenCalledWith(16, 16);
  });

  it("clamps a long gap to the frame budget", () => {
    const step = vi.fn();
    subscribe(step);

    runFrame(4_000);
    expect(step).toHaveBeenLastCalledWith(4_000, 40);

    
    runFrame(3_990);
    expect(step).toHaveBeenLastCalledWith(3_990, 0);
  });

  it("keeps the loop and the other subscribers running when one throws", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const throwing = vi.fn(() => {
      throw new Error("step exploded");
    });
    const healthy = vi.fn();
    subscribe(throwing);
    subscribe(healthy);

    runFrame(16);
    expect(throwing).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledWith(16, 16);
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(1);

    runFrame(32);
    expect(throwing).toHaveBeenCalledTimes(2);
    expect(healthy).toHaveBeenCalledTimes(2);
  });

  it("lets a step unsubscribe itself during a frame without leaving a pending frame", () => {
    const unsubscribe = subscribe(() => unsubscribe());

    runFrame(16);

    expect(frameTickerListenerCount()).toBe(0);
    expect(pending).toHaveLength(0);
  });

  it("starts a subscriber added during a frame on the next frame", () => {
    const order: string[] = [];
    const late = vi.fn(() => order.push("late"));
    let added = false;
    subscribe(() => {
      order.push("early");
      if (!added) {
        added = true;
        subscribe(late);
      }
    });
    subscribe(() => order.push("last"));

    runFrame(16);
    expect(order).toEqual(["early", "last"]);
    expect(late).not.toHaveBeenCalled();
    
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
    expect(pending).toHaveLength(1);

    runFrame(32);
    expect(late).toHaveBeenCalledWith(32, 16);
  });
});
