import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DRAFT_SAVE_DEBOUNCE_MS,
  clearDraftComposer,
  flushDraftComposerSaves,
  loadDraftComposer,
  scheduleDraftComposerSave,
} from "./draftComposerStore";

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  flushDraftComposerSaves();
  vi.useRealTimers();
});

it("debounces keystrokes into one write of the latest text", () => {
  const setItem = vi.spyOn(Storage.prototype, "setItem");
  scheduleDraftComposerSave("p1", "h");
  scheduleDraftComposerSave("p1", "he");
  scheduleDraftComposerSave("p1", "hey");
  expect(loadDraftComposer("p1")).toBe("");
  vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS);
  expect(loadDraftComposer("p1")).toBe("hey");
  expect(setItem).toHaveBeenCalledTimes(1);
  setItem.mockRestore();
});

it("flushes pending text on pagehide and when the tab is hidden", () => {
  scheduleDraftComposerSave("p1", "unload");
  window.dispatchEvent(new Event("pagehide"));
  expect(loadDraftComposer("p1")).toBe("unload");

  scheduleDraftComposerSave("p1", "hidden");
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(loadDraftComposer("p1")).toBe("hidden");
  visibility.mockRestore();
});

it("never resurrects a cleared draft from a pending save", () => {
  scheduleDraftComposerSave("p1", "sent");
  clearDraftComposer("p1");
  vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS);
  expect(loadDraftComposer("p1")).toBe("");
});
