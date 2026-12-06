import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerEffortControl } from "../ComposerEffortControl";
import type { ReasoningEffort } from "../../../../adapters/transport/agentRuntime";
import { ALL_REASONING_EFFORTS } from "../../../settings/lib/providerPresets";

const context = { setTransform: vi.fn(), clearRect: vi.fn(), fillText: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn() };
const glowContext = { setTransform: vi.fn(), clearRect: vi.fn(), fillText: vi.fn(), filter: "none" };
let callbacks: Map<number, FrameRequestCallback>;
let sequence: number;
let reduced: boolean;
let forced: boolean;
let media: MediaQueryList;
let forcedColors: MediaQueryList;
let animations: Array<{ target: Element; frames: Keyframe[]; cancel: ReturnType<typeof vi.fn> }>;
const disconnect = vi.fn();

function mediaQuery(query: string, matches: () => boolean): MediaQueryList {
  const events = new EventTarget();
  return {
    get matches() { return matches(); },
    media: query,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  } as MediaQueryList;
}

beforeEach(() => {
  callbacks = new Map();
  sequence = 0;
  reduced = false;
  forced = false;
  animations = [];
  media = mediaQuery("(prefers-reduced-motion: reduce)", () => reduced);
  forcedColors = mediaQuery("(forced-colors: active)", () => forced);
  vi.spyOn(window, "matchMedia").mockImplementation(query =>
    query.includes("forced-colors") ? forcedColors : media,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return (this.classList.contains("composer-effort-ascii") ? context : glowContext) as unknown as CanvasRenderingContext2D;
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.set(++sequence, callback);
    return sequence;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { callbacks.delete(id); });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect = disconnect;
  });
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value: function (frames: Keyframe[]) {
      const animation = { target: this as Element, frames, cancel: vi.fn(), finished: new Promise(() => {}) };
      animations.push(animation);
      return animation;
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete (Element.prototype as Partial<Element>).animate;
});

function frame(now = performance.now() + 100) {
  act(() => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    pending.forEach(callback => callback(now));
  });
}

function control(effort: ReasoningEffort, levels = ALL_REASONING_EFFORTS, onChange = vi.fn()) {
  return <ComposerEffortControl effort={effort} levels={levels} label="思考强度" onChange={onChange} />;
}

function ringAnimations() {
  return animations.filter(animation => animation.target.classList.contains("composer-effort-impact-ring"));
}

describe("ComposerEffortControl", () => {
  it("bakes a blurred silhouette instead of a per-glyph shadow and keeps style resolution out of the frame loop", async () => {
    const nativeStyle = globalThis.getComputedStyle;
    let accent = "rgb(190, 70, 120)";
    const style = vi.spyOn(globalThis, "getComputedStyle").mockImplementation(element =>
      element instanceof HTMLCanvasElement ? { color: accent } as CSSStyleDeclaration : nativeStyle(element),
    );
    const canvasReads = () => style.mock.calls.filter(([element]) => element instanceof HTMLCanvasElement).length;
    const glyphs: Array<{ color: string; blur?: number }> = [];
    const glows: Array<{ color: string; filter?: unknown; blur?: number }> = [];
    const drawing = context as unknown as CanvasRenderingContext2D;
    const glowDrawing = glowContext as unknown as CanvasRenderingContext2D;
    context.fillText.mockImplementation(() => {
      glyphs.push({ color: String(drawing.fillStyle), blur: drawing.shadowBlur });
    });
    glowContext.fillText.mockImplementation(() => {
      glows.push({ color: String(glowDrawing.fillStyle), filter: glowDrawing.filter, blur: glowDrawing.shadowBlur });
    });

    const view = render(control("high"));
    expect(glyphs.length).toBeGreaterThan(0);
    expect(glyphs.every(glyph => glyph.color === accent)).toBe(true);
    
    expect(glyphs.some(glyph => Number(glyph.blur) > 0)).toBe(false);
    
    
    expect(glows.length).toBeGreaterThan(0);
    expect(glows.every(glow => glow.color === accent)).toBe(true);
    expect(glows.every(glow => String(glow.filter).startsWith("blur("))).toBe(true);
    expect(glows.some(glow => Number(glow.blur) > 0)).toBe(false);
    expect(context.drawImage).toHaveBeenCalled();
    expect(callbacks.size).toBe(0);

    
    
    view.rerender(control("max"));
    expect(callbacks.size).toBe(1);
    const readsBeforeFrames = canvasReads();
    frame();
    frame(performance.now() + 400);
    frame(performance.now() + 800);
    expect(canvasReads()).toBe(readsBeforeFrames);

    accent = "rgb(30, 140, 110)";
    const bakedGlowCalls = glowContext.fillText.mock.calls.length;
    const previousStyle = document.documentElement.getAttribute("style");
    try {
      act(() => { document.documentElement.style.setProperty("--effort-test-accent", accent); });
      await waitFor(() => expect(drawing.fillStyle).toBe(accent));
      expect(glowDrawing.fillStyle).toBe(accent);
      expect(glowContext.fillText.mock.calls.length).toBeGreaterThan(bakedGlowCalls);
    } finally {
      if (previousStyle === null) document.documentElement.removeAttribute("style");
      else document.documentElement.setAttribute("style", previousStyle);
    }
    
    accent = "rgb(10, 20, 30)";
    act(() => { forced = true; forcedColors.dispatchEvent(new Event("change")); });
    expect(drawing.fillStyle).toBe(accent);
    expect(callbacks.size).toBe(1);
  });

  it("draws the halo before the sharp glyphs, with at most one rebuild per frame", () => {
    const nativeStyle = globalThis.getComputedStyle;
    vi.spyOn(globalThis, "getComputedStyle").mockImplementation(element =>
      element instanceof HTMLCanvasElement
        ? { color: "rgb(120, 160, 200)" } as CSSStyleDeclaration
        : nativeStyle(element),
    );
    const order: string[] = [];
    context.drawImage.mockImplementation(() => { order.push("halo"); });
    context.fillText.mockImplementation(() => { order.push("glyph"); });
    glowContext.clearRect.mockImplementation(() => { order.push("bake"); });
    const view = render(control("max"));
    expect(callbacks.size).toBe(1);

    order.length = 0;
    frame(performance.now() + 100);
    expect(order.filter(entry => entry === "halo")).toHaveLength(1);
    expect(order.indexOf("halo")).toBeLessThan(order.indexOf("glyph"));

    
    
    order.length = 0;
    const base = performance.now() + 200;
    frame(base);
    frame(base + 40);
    frame(base + 80);
    expect(order.filter(entry => entry === "halo")).toHaveLength(3);
    const beforeEachHalo = order.join(",").split("halo").slice(0, -1);
    expect(beforeEachHalo.every(segment => segment.split(",").filter(entry => entry === "bake").length <= 1)).toBe(true);
    view.unmount();
  });

  it("maps native slider indices to allowed levels and waits for controlled updates", () => {
    const change = vi.fn();
    const view = render(control("low", ["low", "high", "max"], change));
    const slider = screen.getByRole("slider", { name: "思考强度" });
    expect(slider).toHaveAttribute("max", "2");
    expect(slider).toHaveAttribute("aria-valuetext", "low (低)");
    fireEvent.change(slider, { target: { value: "1" } });
    expect(change).toHaveBeenLastCalledWith("high");
    expect(slider).toHaveValue("0");
    view.rerender(control("high", ["low", "high", "max"], change));
    expect(slider).toHaveValue("1");
    expect(slider).toHaveAttribute("aria-valuetext", "high (高)");
  });

  it("supports controlled drag selection without offering disallowed levels", () => {
    const change = vi.fn();
    function Controlled() {
      const [effort, setEffort] = useState<ReasoningEffort>("low");
      return control(effort, ["low", "high"], next => { change(next); setEffort(next); });
    }
    render(<Controlled />);
    const slider = screen.getByRole("slider");
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1 });
    fireEvent.change(slider, { target: { value: "1" } });
    fireEvent.pointerUp(slider);
    expect(change).toHaveBeenCalledExactlyOnceWith("high");
    expect(slider).toHaveValue("1");
    expect(document.querySelector(".composer-effort-control")).toHaveAttribute("data-motion", "idle");
    expect(callbacks.size).toBe(0);
  });

  it("disables a single-level slider and centers its thumb", () => {
    const change = vi.fn();
    render(control("high", ["high"], change));
    const slider = screen.getByRole("slider");
    expect(slider).toBeDisabled();
    fireEvent.change(slider, { target: { value: "1" } });
    expect(change).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLElement>(".composer-effort-thumb")?.style.left).toBe("50%");
  });

  it("animates lower levels only while dragging and clears work on cancel or blur", () => {
    render(control("high"));
    const slider = screen.getByRole("slider");
    const visual = document.querySelector(".composer-effort-control");
    expect(callbacks.size).toBe(0);
    expect(context.fillText).toHaveBeenCalled();
    fireEvent.pointerDown(slider, { button: 0 });
    expect(visual).toHaveAttribute("data-motion", "drag");
    expect(callbacks.size).toBe(1);
    frame();
    expect(callbacks.size).toBe(1);
    fireEvent.pointerCancel(window);
    expect(visual).toHaveAttribute("data-motion", "idle");
    expect(callbacks.size).toBe(0);
    fireEvent.pointerDown(slider, { button: 0 });
    fireEvent.blur(window);
    expect(callbacks.size).toBe(0);
  });

  it("does not schedule a frame while idle and repaints once when effort changes", () => {
    const view = render(control("low"));
    expect(callbacks.size).toBe(0);
    expect(context.fillText).toHaveBeenCalled();
    context.clearRect.mockClear();
    context.fillText.mockClear();
    view.rerender(control("high"));
    expect(callbacks.size).toBe(0);
    expect(context.clearRect).toHaveBeenCalled();
    expect(context.fillText).toHaveBeenCalled();
  });

  it("tears the running frame loop down on unmount", () => {
    const view = render(control("max"));
    expect(callbacks.size).toBe(1);
    frame();
    expect(callbacks.size).toBe(1);
    view.unmount();
    expect(callbacks.size).toBe(0);
  });

  it("loops only the actual max level, not a provider's last allowed level", () => {
    const view = render(control("xhigh", ["low", "xhigh"]));
    expect(callbacks.size).toBe(0);
    view.rerender(control("max", ["low", "max"]));
    expect(document.querySelector(".composer-effort-control")).toHaveAttribute("data-motion", "loop");
    expect(callbacks.size).toBe(1);
    frame();
    frame(performance.now() + 400);
    expect(context.fillRect).toHaveBeenCalled();
    expect(callbacks.size).toBe(1);
    expect(document.querySelector(".composer-effort-title-text")).toHaveTextContent("max");
    view.rerender(control("low", ["low", "max"]));
    expect(callbacks.size).toBe(0);
  });

  it("does not emit arrival on opening max; emits once per transition into max", () => {
    const view = render(control("max"));
    expect(ringAnimations()).toHaveLength(0);
    view.rerender(control("high"));
    view.rerender(control("max"));
    expect(ringAnimations()).toHaveLength(1);
    expect(ringAnimations()[0].frames[1].transform).toBe("scale(3.2)");
    view.rerender(control("max"));
    expect(ringAnimations()).toHaveLength(1);
    view.rerender(control("low"));
    expect(ringAnimations()[0].cancel).toHaveBeenCalled();
    view.rerender(control("max"));
    expect(ringAnimations()).toHaveLength(2);
  });

  it("slides titles in both directions and removes old layers during rapid changes", () => {
    const view = render(control("low"));
    view.rerender(control("high"));
    const enters = () => animations.filter(animation => animation.target.classList.contains("composer-effort-title-item") && !animation.target.classList.contains("composer-effort-title-ghost"));
    expect(enters()[0].frames[0].transform).toBe("translateX(48px)");
    view.rerender(control("medium"));
    expect(enters()[1].frames[0].transform).toBe("translateX(-48px)");
    expect(document.querySelectorAll(".composer-effort-title-ghost")).toHaveLength(1);
    expect(enters()[0].cancel).toHaveBeenCalled();
    view.unmount();
    expect(enters()[1].cancel).toHaveBeenCalled();
    expect(document.querySelectorAll(".composer-effort-title-ghost")).toHaveLength(0);
  });

  it("stops animation when reduced motion is enabled dynamically", () => {
    const view = render(control("high"));
    view.rerender(control("max"));
    expect(callbacks.size).toBe(1);
    act(() => { reduced = true; media.dispatchEvent(new Event("change")); });
    expect(callbacks.size).toBe(0);
    expect(document.querySelector(".composer-effort-control")).toHaveAttribute("data-motion", "idle");
    expect(document.querySelector(".composer-effort-title-text")).toHaveTextContent("max");
    expect(ringAnimations()[0].cancel).toHaveBeenCalled();
    act(() => { reduced = false; media.dispatchEvent(new Event("change")); });
    expect(callbacks.size).toBe(1);
    expect(ringAnimations()).toHaveLength(1);
  });

  it("pauses when hidden, resumes when visible, and disconnects on unmount", () => {
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const view = render(control("max"));
    expect(callbacks.size).toBe(1);
    act(() => { hidden = true; document.dispatchEvent(new Event("visibilitychange")); });
    expect(callbacks.size).toBe(0);
    act(() => { hidden = false; document.dispatchEvent(new Event("visibilitychange")); });
    expect(callbacks.size).toBe(1);
    view.unmount();
    expect(callbacks.size).toBe(0);
    expect(disconnect).toHaveBeenCalled();
  });
});
