import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  RUNTIME_MOTION_ATTRIBUTE,
  RUNTIME_MOTION_PAUSED,
  installMotionPacing,
  setRuntimeConnectivityQuiet,
  shouldStayQuiet,
} from "./motionPacing";

const paused = () => document.documentElement.getAttribute(RUNTIME_MOTION_ATTRIBUTE) === RUNTIME_MOTION_PAUSED;

beforeEach(() => {
  setRuntimeConnectivityQuiet(false);
  document.documentElement.removeAttribute(RUNTIME_MOTION_ATTRIBUTE);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("stays quiet only when the page cannot be watched", () => {
  expect(shouldStayQuiet({ hidden: true, reducedMotion: false })).toBe(true);
  expect(shouldStayQuiet({ hidden: false, reducedMotion: true })).toBe(true);
  expect(shouldStayQuiet({ hidden: false, reducedMotion: false, externalQuiet: true })).toBe(true);
  expect(shouldStayQuiet({ hidden: false, reducedMotion: false })).toBe(false);
});

it("keeps painting while the window is focused, however long the mouse rests", () => {
  vi.useFakeTimers();
  const teardown = installMotionPacing();
  expect(paused()).toBe(false);

  
  
  for (let step = 0; step < 6; step += 1) {
    vi.advanceTimersByTime(5_000);
    const cell = document.createElement("span");
    document.body.appendChild(cell);
    cell.textContent = `token ${step}`;
    expect(paused()).toBe(false);
  }

  window.dispatchEvent(new Event("pointermove"));
  expect(paused()).toBe(false);
  teardown();
});

it("keeps painting when the window loses focus", () => {
  const teardown = installMotionPacing();
  expect(paused()).toBe(false);

  
  
  window.dispatchEvent(new Event("blur"));
  expect(paused()).toBe(false);

  window.dispatchEvent(new Event("focus"));
  expect(paused()).toBe(false);

  teardown();
  expect(paused()).toBe(false);
});

it("pauses while the document is hidden and resumes when it is shown", () => {
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const teardown = installMotionPacing();
  expect(paused()).toBe(false);

  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(paused()).toBe(true);

  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(paused()).toBe(false);

  teardown();
});

it("starts paused when the document was already hidden", () => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const teardown = installMotionPacing();
  expect(paused()).toBe(true);
  teardown();
});

it("honours reduced motion as a permanent quiet signal", () => {
  const matchMedia = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...matchMedia(query), matches: true }));
  const teardown = installMotionPacing();
  expect(paused()).toBe(true);
  teardown();
});

it("stays paused while connectivity reports quiet and resumes when it clears", () => {
  const teardown = installMotionPacing();
  setRuntimeConnectivityQuiet(true);
  expect(paused()).toBe(true);

  setRuntimeConnectivityQuiet(false);
  expect(paused()).toBe(false);

  teardown();
});
