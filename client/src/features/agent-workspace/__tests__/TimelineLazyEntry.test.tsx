import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import {
  TimelineLazyEntry,
  TRANSCRIPT_ENTRY_READY_EVENT,
} from "../TimelineLazyEntry";

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  constructor(_callback: IntersectionObserverCallback) {
    FakeIntersectionObserver.instances.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe("TimelineLazyEntry", () => {
  beforeEach(() => {
    FakeIntersectionObserver.instances = [];
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    FakeIntersectionObserver.instances = [];
  });

  it("renders the body immediately and reserves no height for it", () => {
    render(
      <TimelineLazyEntry entryId="e1">
        <span>body</span>
      </TimelineLazyEntry>,
    );

    const anchor = document.getElementById("session-entry-e1");
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute("data-session-entry")).toBe("e1");
    expect(screen.getByText("body")).toBeTruthy();
    expect(anchor?.style.minHeight).toBe("");
    expect(anchor?.getAttribute("data-entry-pending")).toBeNull();
    expect(FakeIntersectionObserver.instances).toHaveLength(0);
  });

  it("keeps the appended reveal on the row it started on", () => {
    const { rerender } = render(
      <TimelineLazyEntry entryId="e2" appended>
        <span>appended body</span>
      </TimelineLazyEntry>,
    );
    expect(document.getElementById("session-entry-e2")?.className).toContain(
      "session-entry-appended",
    );

    
    rerender(
      <TimelineLazyEntry entryId="e2">
        <span>appended body</span>
      </TimelineLazyEntry>,
    );
    expect(document.getElementById("session-entry-e2")?.className).toContain(
      "session-entry-appended",
    );

    
    rerender(
      <TimelineLazyEntry key="e3" entryId="e3">
        <span>history body</span>
      </TimelineLazyEntry>,
    );
    expect(document.getElementById("session-entry-e3")?.className).not.toContain(
      "session-entry-appended",
    );
  });

  it("reports readiness with a bubbling event once the body has laid out", async () => {
    const reported: string[] = [];
    const { container } = render(
      <div
        data-testid="viewport"
        onClick={() => undefined}
        ref={element => {
          element?.addEventListener(TRANSCRIPT_ENTRY_READY_EVENT, event => {
            const target = event.target as HTMLElement | null;
            reported.push(target?.dataset.sessionEntry ?? "");
          });
        }}
      >
        <TimelineLazyEntry entryId="e4">
          <span>settled body</span>
        </TimelineLazyEntry>
      </div>,
    );
    
    expect(container.querySelector('[data-session-entry="e4"]')).not.toBeNull();
    await act(async () => {});
    await waitFor(() => expect(reported).toEqual(["e4"]));
  });
});
