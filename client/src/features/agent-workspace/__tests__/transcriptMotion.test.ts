import { beforeEach, describe, expect, it } from "vitest";
import {
  measuredTailTarget,
  registerMeasuredTail,
  releaseMeasuredTail,
  releaseTailHold,
  requestScrollDelta,
  requestScrollTop,
  requestTailFollow,
  setTailPinned,
  transcriptMotionWrites,
} from "../transcriptMotion";







const CLIENT_HEIGHT = 300;

function makePort(initial: { top: number; height: number }) {
  let top = initial.top;
  let height = initial.height;
  const writes: number[] = [];
  const smooth: Array<{ top: number; behavior?: ScrollBehavior }> = [];
  
  const spacer = document.createElement("div");
  spacer.setAttribute("data-transcript-tail-hold", "");
  Object.defineProperty(spacer, "offsetHeight", {
    get: () => parseFloat(spacer.style.height) || 0,
  });
  const spacerHeight = () => parseFloat(spacer.style.height) || 0;
  const port = {
    dataset: {} as DOMStringMap,
    querySelector: (selector: string) =>
      selector === "[data-transcript-tail-hold]" ? spacer : null,
    get scrollHeight() {
      return height + spacerHeight();
    },
    get clientHeight() {
      return CLIENT_HEIGHT;
    },
    get scrollTop() {
      
      
      return Math.max(0, Math.min(top, height + spacerHeight() - CLIENT_HEIGHT));
    },
    set scrollTop(value: number) {
      
      writes.push(value);
      top = Math.max(0, Math.min(value, height + spacerHeight() - CLIENT_HEIGHT));
    },
    scrollTo(options: { top: number; behavior?: ScrollBehavior }) {
      smooth.push(options);
    },
  };
  return {
    port: port as unknown as HTMLElement,
    writes,
    smooth,
    grow(delta: number) {
      height += delta;
    },
    get top() {
      return top;
    },
    get spacer() {
      return spacerHeight();
    },
  };
}


const tick = () => Promise.resolve();

const frame = () => new Promise(requestAnimationFrame);

beforeEach(() => {
  
});

describe("transcript motion scheduler", () => {
  it("merges every intent raised in one task into a single write", async () => {
    const harness = makePort({ top: 690, height: 1000 });
    requestTailFollow(harness.port);
    requestScrollDelta(harness.port, 12);
    requestTailFollow(harness.port);
    await tick();
    
    expect(harness.writes).toEqual([700]);
    expect(transcriptMotionWrites(harness.port)).toEqual({ instant: 1 });
  });

  it("keeps token-sized growth instant so the tail never trails the stream", async () => {
    const harness = makePort({ top: 700, height: 1000 });
    harness.grow(9);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.smooth).toEqual([]);
    expect(harness.writes.at(-1)).toBe(709);
  });

  it("lands a whole row in the write that follows it", async () => {
    const harness = makePort({ top: 700, height: 1000 });
    harness.grow(48);
    requestTailFollow(harness.port);
    await tick();
    
    
    expect(harness.smooth).toEqual([]);
    expect(harness.writes).toEqual([748]);
    expect(transcriptMotionWrites(harness.port)).toEqual({ instant: 1 });
  });

  it("writes nothing more when a repeated delivery finds the tail already landed", async () => {
    const harness = makePort({ top: 700, height: 1000 });
    harness.grow(48);
    requestTailFollow(harness.port);
    await tick();
    requestTailFollow(harness.port);
    await tick();
    expect(harness.smooth).toEqual([]);
    expect(harness.writes).toEqual([748]);
  });

  it("lands a large jump in one write instead of animating it", async () => {
    const harness = makePort({ top: 700, height: 1000 });
    harness.grow(200);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.smooth).toEqual([]);
    expect(harness.writes).toEqual([900]);
  });

  it("holds the lane instead of following a transient shrink", async () => {
    const harness = makePort({ top: 690, height: 1000 });
    requestTailFollow(harness.port);
    await tick();
    expect(harness.writes).toEqual([700]);

    
    
    harness.grow(-40);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.spacer).toBe(40);
    expect(harness.writes).toEqual([700]);

    
    harness.grow(20);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.spacer).toBe(20);
    expect(harness.writes).toEqual([700]);

    harness.grow(30);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.spacer).toBe(0);
    expect(harness.writes).toEqual([700, 710]);
  });

  it("drops the reserved space when the tail stops moving", async () => {
    
    
    
    const harness = makePort({ top: 690, height: 1000 });
    requestTailFollow(harness.port);
    await tick();
    expect(harness.writes).toEqual([700]);

    harness.grow(-400);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.spacer).toBe(160);

    await frame();
    await frame();
    expect(harness.spacer).toBe(0);

    
    requestTailFollow(harness.port);
    await tick();
    expect(harness.port.scrollTop).toBe(300);
  });

  it("keeps the reserve while the tail is still shrinking", async () => {
    const harness = makePort({ top: 690, height: 1000 });
    requestTailFollow(harness.port);
    await tick();

    harness.grow(-90);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.spacer).toBe(90);

    
    await frame();
    harness.grow(-90);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.spacer).toBe(160);

    await frame();
    await frame();
    expect(harness.spacer).toBe(0);
  });

  it("drops the reserved space when the reader asks for the real end", async () => {
    const harness = makePort({ top: 690, height: 1000 });
    requestTailFollow(harness.port);
    await tick();
    harness.grow(-60);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.spacer).toBe(60);

    
    
    releaseTailHold(harness.port);
    expect(harness.spacer).toBe(0);
  });

  it("follows the measured tail while a virtualized row is still an estimate", async () => {
    
    
    
    
    const harness = makePort({ top: 670, height: 2260 });
    registerMeasuredTail(harness.port, () => 1000);
    try {
      requestTailFollow(harness.port);
      await tick();
      expect(harness.writes).toEqual([1000]);
      expect(transcriptMotionWrites(harness.port)).toEqual({ instant: 1 });
    } finally {
      releaseMeasuredTail(harness.port);
    }
  });

  it("waits while the tail rows are still being measured", async () => {
    const harness = makePort({ top: 670, height: 1000 });
    let measured: number | null | undefined = null;
    registerMeasuredTail(harness.port, () => measured);
    try {
      harness.grow(300);
      requestTailFollow(harness.port);
      await tick();
      
      expect(harness.writes).toEqual([]);
      measured = 1000;
      requestTailFollow(harness.port);
      await tick();
      expect(harness.writes).toEqual([1000]);
    } finally {
      releaseMeasuredTail(harness.port);
    }
  });

  it("keeps the plain scrollport end for a surface that reports no measured tail", async () => {
    const harness = makePort({ top: 670, height: 1200 });
    registerMeasuredTail(harness.port, () => undefined);
    try {
      requestTailFollow(harness.port);
      await tick();
      expect(harness.writes).toEqual([900]);
      expect(measuredTailTarget(harness.port)).toBeUndefined();
    } finally {
      releaseMeasuredTail(harness.port);
    }
  });

  it("drops tail follow while the reader is in history", async () => {
    const harness = makePort({ top: 120, height: 4000 });
    setTailPinned(harness.port, false);
    harness.grow(48);
    requestTailFollow(harness.port);
    await tick();
    expect(harness.writes).toEqual([]);
    expect(harness.smooth).toEqual([]);
  });

  it("lets an absolute anchor supersede corrections measured before it", async () => {
    const harness = makePort({ top: 120, height: 4000 });
    setTailPinned(harness.port, false);
    requestScrollDelta(harness.port, 40);
    requestScrollTop(harness.port, 900);
    await tick();
    expect(harness.writes).toEqual([900]);
  });

  it("sums measured corrections into one write", async () => {
    const harness = makePort({ top: 120, height: 4000 });
    setTailPinned(harness.port, false);
    requestScrollDelta(harness.port, 40);
    requestScrollDelta(harness.port, -15);
    await tick();
    expect(harness.writes).toEqual([145]);
  });
});
