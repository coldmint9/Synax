import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QAvatar, qAvatarMotionVars } from "./QAvatar";
import { Q_AVATAR_EYE_FILL, Q_AVATAR_SPIN_MS } from "./qAvatarMath";
import { qAvatarTickerListenerCount } from "./qAvatarTicker";
import { qAvatarTrickListenerCount } from "./qAvatarTricks";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

interface PendingFrame {
  id: number;
  callback: FrameRequestCallback;
}






function installFrameQueue() {
  let now = 0;
  const pending: PendingFrame[] = [];
  let nextId = 1;
  let stubbed = false;
  const ensureStubbed = () => {
    if (stubbed) return;
    stubbed = true;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        const id = nextId;
        nextId += 1;
        pending.push({ id, callback });
        return id;
      }),
    );
    vi.stubGlobal(
      "cancelAnimationFrame",
      vi.fn((id: number) => {
        const index = pending.findIndex((frame) => frame.id === id);
        if (index >= 0) pending.splice(index, 1);
      }),
    );
  };
  ensureStubbed();
  return {
    pending,
    run(frames: number, dt = 40) {
      for (let index = 0; index < frames; index += 1) {
        const frame = pending.shift();
        if (!frame) throw new Error("expected a scheduled animation frame");
        now += dt;
        act(() => frame.callback(now));
      }
    },
  };
}

describe("QAvatar", () => {
  it("renders the soft-body face for a stable seed", () => {
    const { container } = render(<QAvatar seed="a1" hue={262} preview />);
    const face = screen.getByTestId("q-avatar");
    expect(face).toHaveAttribute("data-seed", "a1");
    expect(face).toHaveAttribute("data-shape", "cloud");
    expect(face).toHaveAttribute("data-preview", "true");
    expect(face).toHaveAttribute("data-motion", "static");
    const path = container.querySelector(".q-avatar__skin");
    expect(path).not.toBeNull();
    expect(path?.getAttribute("d")?.length).toBeGreaterThan(20);
    expect(path?.getAttribute("fill")).toBe("#b8a6ff");
    expect(container.querySelectorAll(".q-avatar__eye")).toHaveLength(2);
  });

  it("does not start a motion loop when the user prefers reduced motion", () => {
    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    render(<QAvatar seed="a1" reduceMotion preview />);
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-reduced", "true");
    expect(screen.getByTestId("q-avatar")).not.toHaveAttribute("data-cycle");
    expect(raf).not.toHaveBeenCalled();
  });

  it("keeps two mounts of the same bot visually in sync at rest", () => {
    const { container } = render(
      <>
        <QAvatar seed="research" hue={200} reduceMotion preview />
        <QAvatar seed="research" hue={200} reduceMotion preview />
      </>,
    );
    const paths = container.querySelectorAll(".q-avatar__skin");
    expect(paths).toHaveLength(2);
    expect(paths[0]?.getAttribute("d")).toBe(paths[1]?.getAttribute("d"));
    expect(paths[0]?.getAttribute("fill")).toBe(paths[1]?.getAttribute("fill"));
  });

  it("keeps idle faces on compositor CSS and hands working faces to the JS ticker", () => {
    const frames = installFrameQueue();
    const { rerender, container } = render(<QAvatar seed="rail" hue={210} state="idle" />);
    const face = screen.getByTestId("q-avatar");
    expect(face).toHaveAttribute("data-motion", "css");
    expect(face).toHaveAttribute("data-state", "idle");
    expect(frames.pending).toHaveLength(0);
    expect(qAvatarTickerListenerCount()).toBe(0);
    const idleSkin = container.querySelector(".q-avatar__skin")?.getAttribute("d");

    rerender(<QAvatar seed="rail" hue={210} state="working" />);
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-motion", "js");
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-state", "working");
    expect(qAvatarTickerListenerCount()).toBe(1);
    
    frames.run(10);
    expect(container.querySelector(".q-avatar__skin")?.getAttribute("d")).not.toBe(idleSkin);
    
    expect(container.querySelector(".q-avatar__mouth")).toBeNull();
    const happy = container.querySelectorAll(".q-avatar__face .q-avatar__happy-eye");
    expect(happy).toHaveLength(2);
    expect(Array.from(happy).map((eye) => eye.getAttribute("d"))).toEqual(["", ""]);
  });

  it("keeps motion phase vars stable for the same bot id", () => {
    expect(qAvatarMotionVars("a1")).toEqual(qAvatarMotionVars("a1"));
    expect(qAvatarMotionVars("a1")).not.toEqual(qAvatarMotionVars("a2"));
  });

  it("mounts flip, spin, bounce, and happy-eye layers without a mouth, a sheen or a JS morph loop", () => {
    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const { container } = render(<QAvatar seed="rail" hue={210} state="idle" />);
    expect(container.querySelector(".q-avatar__bounce")).not.toBeNull();
    expect(container.querySelector(".q-avatar__spin")).not.toBeNull();
    expect(container.querySelector(".q-avatar__flip")).not.toBeNull();
    expect(container.querySelector(".q-avatar__skin")).not.toBeNull();
    expect(container.querySelectorAll(".q-avatar__skin")).toHaveLength(1);
    expect(container.querySelectorAll(".q-avatar__face .q-avatar__happy-eye")).toHaveLength(2);
    expect(container.querySelector(".q-avatar__mouth")).toBeNull();
    expect(container.querySelector(".q-avatar__form")).toBeNull();
    expect(container.querySelector(".q-avatar__spec")).toBeNull();
    expect(container.querySelector(".q-avatar__volume")).toBeNull();
    expect(container.querySelector(".q-avatar__slice")).toBeNull();
    expect(container.querySelector(".q-avatar__sheen")).toBeNull();
    expect(raf).not.toHaveBeenCalled();
    expect(qAvatarTickerListenerCount()).toBe(0);
  });

  it("lets sidebar faces use CSS interaction without scheduling idle tricks", () => {
    vi.useFakeTimers();
    render(<QAvatar seed="sidebar" idleTricks={false} />);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-motion", "css");
    expect(qAvatarTrickListenerCount()).toBe(0);
    expect(qAvatarTickerListenerCount()).toBe(0);
  });

  it("plays at most one hop, flip, or spin at a time among many idle faces", () => {
    vi.useFakeTimers();
    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const { container, unmount } = render(
      <>
        {Array.from({ length: 12 }, (_, index) => (
          <QAvatar key={index} seed={`rail-${index}`} hue={210} state="idle" />
        ))}
      </>,
    );
    expect(qAvatarTrickListenerCount()).toBe(12);
    expect(raf).not.toHaveBeenCalled();
    expect(qAvatarTickerListenerCount()).toBe(0);
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(container.querySelectorAll("[data-trick]").length).toBeLessThanOrEqual(1);
    expect(qAvatarTickerListenerCount()).toBeLessThanOrEqual(1);
    unmount();
    expect(qAvatarTrickListenerCount()).toBe(0);
    expect(qAvatarTickerListenerCount()).toBe(0);
  });

  it("spins a working head on the shared ticker and hides the eyes on the back", () => {
    const { run } = installFrameQueue();
    const { container, unmount } = render(<QAvatar seed="rail" hue={210} state="working" />);
    const face = screen.getByTestId("q-avatar");
    expect(face).toHaveAttribute("data-motion", "js");
    expect(face).toHaveAttribute("data-state", "working");
    
    expect(qAvatarTickerListenerCount()).toBe(1);
    expect(qAvatarTrickListenerCount()).toBe(0);

    const skinPath = () => container.querySelector(".q-avatar__skin")?.getAttribute("d");
    const eyeWidths = () =>
      Array.from(container.querySelectorAll(".q-avatar__eye")).map((eye) =>
        Number(eye.getAttribute("width")),
      );
    const restPath = skinPath();
    const restEyes = eyeWidths();
    expect(restEyes.every((width) => width > 14)).toBe(true);
    
    const turnFrames = Q_AVATAR_SPIN_MS / 40;

    
    run(20);
    expect(skinPath()).not.toBe(restPath);
    expect(eyeWidths()).not.toEqual(restEyes);
    expect(
      container.querySelector(".q-avatar__face .q-avatar__happy-eye")?.getAttribute("d"),
    ).toBe("");

    
    run(20);
    expect(eyeWidths()).toEqual([0, 0]);
    expect(skinPath()).not.toBe(restPath);

    
    run(turnFrames - 40);
    expect(eyeWidths().every((width) => width > 14)).toBe(true);

    unmount();
    expect(qAvatarTickerListenerCount()).toBe(0);
  });

  it("spins a running head on the shared ticker too", () => {
    const { run } = installFrameQueue();
    const { container } = render(<QAvatar seed="run" hue={210} state="running" />);
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-motion", "js");
    expect(qAvatarTickerListenerCount()).toBe(1);
    const before = container.querySelector(".q-avatar__skin")?.getAttribute("d");
    run(10);
    expect(container.querySelector(".q-avatar__skin")?.getAttribute("d")).not.toBe(before);
  });

  it("turns a forced spin on any pose, and drops it under reduced motion", () => {
    const { run } = installFrameQueue();
    const turned = render(<QAvatar seed="read" hue={210} state="reading" spin />);
    const face = screen.getByTestId("q-avatar");
    expect(face).toHaveAttribute("data-spin", "true");
    expect(face).toHaveAttribute("data-motion", "js");
    
    expect(qAvatarTickerListenerCount()).toBe(1);
    const before = turned.container.querySelector(".q-avatar__skin")?.getAttribute("d");
    run(10);
    expect(turned.container.querySelector(".q-avatar__skin")?.getAttribute("d")).not.toBe(before);
    
    
    const eyeWidths = () =>
      Array.from(turned.container.querySelectorAll(".q-avatar__eye")).map((eye) =>
        Number(eye.getAttribute("width")),
      );
    run(30);
    expect(eyeWidths()).toEqual([0, 0]);
    turned.unmount();
    expect(qAvatarTickerListenerCount()).toBe(0);

    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    render(<QAvatar seed="read" hue={210} state="reading" spin reduceMotion />);
    const still = screen.getByTestId("q-avatar");
    expect(still).toHaveAttribute("data-motion", "static");
    expect(still).not.toHaveAttribute("data-spin");
    expect(qAvatarTickerListenerCount()).toBe(0);
    expect(raf).not.toHaveBeenCalled();
  });

  it("keeps turning an in-flight pose that is not working or running", () => {
    const { run } = installFrameQueue();
    const turned = render(<QAvatar seed="read" hue={210} state="reading" spin />);
    const face = screen.getByTestId("q-avatar");
    
    expect(face).toHaveAttribute("data-state", "reading");
    expect(face).toHaveAttribute("data-spin", "true");
    expect(face).toHaveAttribute("data-motion", "js");
    
    expect(qAvatarTickerListenerCount()).toBe(1);
    const skinPath = () => turned.container.querySelector(".q-avatar__skin")?.getAttribute("d");
    const before = skinPath();
    run(10);
    expect(skinPath()).not.toBe(before);
    turned.unmount();
    expect(qAvatarTickerListenerCount()).toBe(0);

    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    render(<QAvatar seed="read" hue={210} state="reading" spin reduceMotion />);
    const still = screen.getByTestId("q-avatar");
    expect(still).toHaveAttribute("data-motion", "static");
    expect(still).not.toHaveAttribute("data-spin");
    expect(qAvatarTickerListenerCount()).toBe(0);
    expect(raf).not.toHaveBeenCalled();
  });

  it("keeps reduced-motion working faces static without a ticker or an animation frame", () => {
    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const { container } = render(<QAvatar seed="rail" hue={210} state="working" reduceMotion />);
    const face = screen.getByTestId("q-avatar");
    expect(face).toHaveAttribute("data-motion", "static");
    expect(qAvatarTickerListenerCount()).toBe(0);
    expect(qAvatarTrickListenerCount()).toBe(0);
    expect(raf).not.toHaveBeenCalled();
    
    expect(container.querySelector(".q-avatar__skin")?.getAttribute("d")?.length).toBeGreaterThan(20);
  });

  it("paints a smile on a done face with and without reduced motion", () => {
    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const settled = render(<QAvatar seed="rail" hue={210} state="done" />);
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-state", "done");
    const settledEyes = settled.container.querySelectorAll(".q-avatar__face .q-avatar__happy-eye");
    expect(settledEyes).toHaveLength(2);
    for (const eye of Array.from(settledEyes)) {
      expect(eye.getAttribute("d")).toContain("Q");
      expect(eye.getAttribute("stroke")).toBe(Q_AVATAR_EYE_FILL);
    }
    expect(settled.container.querySelector(".q-avatar__mouth")).toBeNull();
    settled.unmount();

    const still = render(<QAvatar seed="rail" hue={210} state="done" reduceMotion preview />);
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-motion", "static");
    expect(
      still.container.querySelector(".q-avatar__face .q-avatar__happy-eye")?.getAttribute("d"),
    ).not.toBe("");
    still.unmount();

    const idle = render(<QAvatar seed="rail" hue={210} state="idle" />);
    expect(
      idle.container.querySelector(".q-avatar__face .q-avatar__happy-eye")?.getAttribute("d"),
    ).toBe("");
    expect(raf).not.toHaveBeenCalled();
  });

  it("starts a JS morph loop only for a visible hire-hero showcase, and stops it off-screen", () => {
    const raf = vi.fn(() => 1);
    const cancel = vi.fn();
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", cancel);

    type IoCallback = (entries: Array<{ target: Element; isIntersecting: boolean; intersectionRatio: number }>) => void;
    const observed: Element[] = [];
    let ioCallback: IoCallback | null = null;
    class FakeIntersectionObserver {
      constructor(callback: IoCallback) {
        ioCallback = callback;
      }
      observe(element: Element) {
        observed.push(element);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);

    render(<QAvatar seed="hero" hue={210} size="hero" cycle />);
    const face = screen.getByTestId("q-avatar");
    expect(face).toHaveAttribute("data-motion", "js");
    expect(face).toHaveAttribute("data-cycle", "true");
    expect(raf).toHaveBeenCalled();
    expect(qAvatarTickerListenerCount()).toBe(1);

    raf.mockClear();
    act(() => {
      ioCallback?.(
        observed.map((target) => ({ target, isIntersecting: false, intersectionRatio: 0 })),
      );
    });
    expect(qAvatarTickerListenerCount()).toBe(0);
    expect(cancel).toHaveBeenCalled();
    expect(face).toHaveAttribute("data-visible", "false");
  });
});
