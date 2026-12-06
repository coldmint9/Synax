import { describe, expect, it } from "vitest";
import {
  MAC_FULLSCREEN_INSET,
  MAC_TRAFFIC_LIGHT_CLEARANCE,
  macToolbarInsetPx,
} from "./macToolbarInset";

describe("macOS toolbar inset", () => {
  it("clears the native traffic lights at the default scale", () => {
    expect(macToolbarInsetPx({ fullscreen: false })).toBe(
      MAC_TRAFFIC_LIGHT_CLEARANCE,
    );
  });

  it("keeps the visual clearance when page zoom or the interface scale grows", () => {
    expect(macToolbarInsetPx({ fullscreen: false, zoomFactor: 1.25 })).toBe(70.4);
    expect(macToolbarInsetPx({ fullscreen: false, uiScale: 1.5 })).toBe(58.67);
    expect(
      macToolbarInsetPx({ fullscreen: false, zoomFactor: 1.25, uiScale: 1.5 }),
    ).toBe(46.93);
  });

  it("aligns with the content edge while fullscreen hides the lights", () => {
    expect(macToolbarInsetPx({ fullscreen: true })).toBe(MAC_FULLSCREEN_INSET);
    expect(macToolbarInsetPx({ fullscreen: true, zoomFactor: 2, uiScale: 2 })).toBe(
      MAC_FULLSCREEN_INSET,
    );
  });

  it("ignores unusable geometry instead of collapsing the toolbar", () => {
    for (const zoomFactor of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(macToolbarInsetPx({ fullscreen: false, zoomFactor })).toBe(
        MAC_TRAFFIC_LIGHT_CLEARANCE,
      );
    }
    expect(macToolbarInsetPx({ fullscreen: false, uiScale: 0 })).toBe(
      MAC_TRAFFIC_LIGHT_CLEARANCE,
    );
  });
});
