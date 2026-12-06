import { afterEach, describe, expect, it, vi } from "vitest";
import { attachSmilPlayback, shouldPlaySmil, __resetSmilPlaybackForTests } from "../smilPlayback";

describe("shouldPlaySmil", () => {
  const quiet = { hidden: false, reducedMotion: false, pagePaused: false };

  it("plays a visible live chip", () => {
    expect(shouldPlaySmil({ live: true, visible: true }, quiet)).toBe(true);
  });

  it("keeps a visible live chip moving on a quiet page", () => {
    expect(shouldPlaySmil({ live: true, visible: true }, { ...quiet, pagePaused: true })).toBe(true);
  });

  it("pauses when the chip leaves the viewport, the tab hides, or motion is reduced", () => {
    expect(shouldPlaySmil({ live: true, visible: false }, quiet)).toBe(false);
    expect(shouldPlaySmil({ live: true, visible: true }, { ...quiet, hidden: true })).toBe(false);
    expect(shouldPlaySmil({ live: true, visible: true }, { ...quiet, reducedMotion: true })).toBe(false);
  });

  it("pauses a decorative (non-live) chip once the page is quiet", () => {
    expect(shouldPlaySmil({ live: false, visible: true }, quiet)).toBe(true);
    expect(shouldPlaySmil({ live: false, visible: true }, { ...quiet, pagePaused: true })).toBe(false);
  });
});


function stubPauseControl(svg: SVGSVGElement): void {
  let paused = false;
  Object.assign(svg, {
    pauseAnimations() {
      paused = true;
    },
    unpauseAnimations() {
      paused = false;
    },
    animationsPaused() {
      return paused;
    },
  });
}

function mountMark(): { host: HTMLSpanElement; svg: SVGSVGElement } {
  const host = document.createElement("span");
  host.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle r="2"><animate attributeName="r" values="1;2;1" dur="1s" repeatCount="indefinite" /></circle></svg>';
  document.body.appendChild(host);
  const svg = host.querySelector("svg");
  if (!svg) throw new Error("svg missing");
  stubPauseControl(svg);
  return { host, svg };
}

describe("attachSmilPlayback resume", () => {
  afterEach(() => {
    __resetSmilPlaybackForTests();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("replaces the svg so SMIL restarts after the window was hidden", () => {
    const { host, svg } = mountMark();
    const detach = attachSmilPlayback(svg, true);
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);

    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));

    const next = host.querySelector("svg");
    expect(next).not.toBeNull();
    expect(next).not.toBe(svg);
    expect(next?.querySelector("animate")).not.toBeNull();
    detach();
  });

  it("restarts SMIL when the window is focused again after a session switch", () => {
    const { host, svg } = mountMark();
    attachSmilPlayback(svg, true);
    window.dispatchEvent(new Event("focus"));
    const next = host.querySelector("svg");
    expect(next).not.toBeNull();
    expect(next).not.toBe(svg);
    expect(next?.querySelector("animate")).not.toBeNull();
  });
});
